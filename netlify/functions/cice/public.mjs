import { createHash, randomBytes } from 'node:crypto';
import { checkAnswers, flow, quotaFor } from '../../../src/cice/logic.mjs';
import { closedAt, fail, json } from './http.mjs';

// Web link and QR self-completion, no sign-in (contract "API shape" draft 3 on GRE-7883, section 6, "Web link and QR").
// Requests run as role cice_public with the link's token set, so row-level security shows only that active link,
// its survey and the responses started on it.

export const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RESUME_KEY = /^[A-Za-z0-9_-]{43}$/;
const BODY_LIMIT = 200_000;
const COOKIE = 'cice_resume';
const COOKIE_DAYS = 60;
// Shared phones and mobile networks put many respondents behind one address, so the limits are generous.
export const LIMITS = { any: { hits: 300, seconds: 60 }, start: { hits: 60, seconds: 600 } };

const newResumeKey = () => randomBytes(32).toString('base64url');
const sha256 = value => createHash('sha256').update(value).digest('hex');

const notFound = () => fail(404, 'not_found', 'This survey link is not available.');
const closed = () => fail(410, 'closed', 'This survey has closed. Thank you for your interest.');
const responded = () => fail(409, 'already_responded', 'You have already answered this survey. Thank you.');
const invalid = (error = 'This request is not valid.') => fail(400, 'invalid_request', error);

class BadRequest extends Error {}

async function bodyOf(request) {
  const text = await request.text();
  if (text.length > BODY_LIMIT) throw Object.assign(new BadRequest('too large'), { tooLarge: true });
  let body;
  try { body = JSON.parse(text); } catch { throw new BadRequest('bad json'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('not an object');
  return body;
}

export function cookieValue(request, name = COOKIE) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

// One cookie per link: its path is the link's own API path, so the browser sends it only for that token.
export const resumeCookie = (token, key) =>
  `${COOKIE}=${key}; Path=/api/cice/public/${token}; Max-Age=${COOKIE_DAYS * 86_400}; HttpOnly; Secure; SameSite=Lax`;

// A rate-limit key that does not keep the caller's address.
export const callerKey = (scope, ip) => `${scope}:${sha256(`cice-public:${ip || 'unknown'}`).slice(0, 40)}`;

async function linkState(client) {
  const row = (await client.query(`SELECT l.id, l.kind, l.channel, s.id AS survey_id, s.name, s.status, s.closes::text AS closes,
      c.name AS client_name, c.accent, c.logo_url
    FROM cice.links l JOIN cice.surveys s ON s.id = l.survey_id JOIN cice.clients c ON c.id = s.client_id
    WHERE l.id = cice.public_link()`)).rows[0];
  return row && row.status !== 'draft' ? row : null;
}

async function newestVersion(client, surveyId) {
  return (await client.query(`SELECT number, definition FROM cice.versions WHERE survey_id = $1
    ORDER BY number DESC LIMIT 1`, [surveyId])).rows[0];
}

const quotaCounts = async client => (await client.query('SELECT cice.public_quota_counts() AS counts')).rows[0].counts;

// The response this browser started on this link, found by its resume key.
async function ownResponse(client, key) {
  if (!key || !RESUME_KEY.test(key)) return null;
  return (await client.query(`SELECT r.id, r.status, r.version FROM cice.link_responses lr
    JOIN cice.responses r ON r.id = lr.response_id
    WHERE lr.link_id = cice.public_link() AND lr.resume_key_hash = $1`, [sha256(key)])).rows[0] ?? null;
}

async function getSurvey(client, link) {
  const version = await newestVersion(client, link.survey_id);
  if (!version) return notFound();
  return json({
    survey: { name: link.name, brand: { name: link.client_name, logoUrl: link.logo_url, accent: link.accent } },
    version: version.number, definition: version.definition, quotaCounts: await quotaCounts(client),
  });
}

async function start(request, client, link, token) {
  const body = await bodyOf(request);
  if (body.consent !== true) return invalid('Consent is needed to start the survey.');
  const key = cookieValue(request) || (typeof body.resumeKey === 'string' ? body.resumeKey : null);
  const own = await ownResponse(client, key);
  if (own) {
    if (own.status !== 'partial') return responded();
    // Same browser coming back: carry on with the response it already started.
    return json({ responseId: own.id, resumeKey: key, version: own.version });
  }
  await client.query("SELECT pg_advisory_xact_lock(hashtext('cice.link:' || $1))", [link.id]);
  if (link.kind === 'single_use') {
    // Hard check: a single-use link carries one response, whoever opens it.
    const used = await client.query('SELECT 1 FROM cice.responses WHERE link_id = cice.public_link() LIMIT 1');
    if (used.rows.length) return responded();
  }
  const version = await newestVersion(client, link.survey_id);
  if (!version) return notFound();
  const resumeKey = newResumeKey();
  const created = await client.query(`INSERT INTO cice.responses(survey_id, version, channel, link_id, status, consent_at, started_at)
    VALUES ($1, $2, $3, cice.public_link(), 'partial', now(), now()) RETURNING id`, [link.survey_id, version.number, link.channel]);
  const responseId = created.rows[0].id;
  await client.query(`INSERT INTO cice.link_responses(link_id, resume_key_hash, response_id)
    VALUES (cice.public_link(), $1, $2)`, [sha256(resumeKey), responseId]);
  const response = json({ responseId, resumeKey, version: version.number }, 201);
  response.headers.append('Set-Cookie', resumeCookie(token, resumeKey));
  return response;
}

async function save(request, client, link) {
  const body = await bodyOf(request);
  if (!UUID.test(body.responseId ?? '') || typeof body.resumeKey !== 'string' || !body.answers ||
      typeof body.answers !== 'object' || Array.isArray(body.answers) || (body.done !== undefined && typeof body.done !== 'boolean')) {
    return invalid('Send responseId, resumeKey and answers, and done when the survey is finished.');
  }
  const own = await ownResponse(client, body.resumeKey);
  if (!own || own.id !== body.responseId) return fail(404, 'not_found', 'This response was not found. Open the survey link again.');
  if (own.status !== 'partial') return responded();
  if (!body.done) {
    // Partial save: the respondent can come back with the same link. Checked in full when it is finished.
    await client.query(`UPDATE cice.responses SET answers = $2, received_at = now() WHERE id = $1`, [own.id, body.answers]);
    return json({ ok: true, status: 'partial' });
  }
  const def = (await client.query('SELECT definition FROM cice.versions WHERE survey_id = $1 AND number = $2',
    [link.survey_id, own.version])).rows[0].definition;
  // One finish at a time per survey, so two respondents cannot both take the last place in a quota.
  await client.query("SELECT pg_advisory_xact_lock(hashtext('cice.quota:' || $1))", [link.survey_id]);
  const counts = await quotaCounts(client);
  const run = flow(def, body.answers, counts, { done: true });
  // A respondent may finish the whole path (the quota filled while they answered) or stop where the quota ended it.
  // Either is accepted; the server's counts decide the status.
  const errors = list => list.filter(problem => problem.severity === 'error');
  let problems = errors(checkAnswers(def, body.answers));
  if (problems.length && run.status === 'over_quota') {
    const counted = errors(checkAnswers(def, body.answers, counts));
    if (!counted.length) problems = counted;
  }
  if (run.status === 'in_progress') problems.push({ severity: 'error', path: 'answers', message: 'The survey is not finished yet.' });
  if (problems.length) {
    return fail(422, 'invalid_answers', 'Some answers need another look before you finish.', { problems });
  }
  const quotas = run.status === 'complete' ? quotaFor(def, body.answers) : [];
  const finished = await client.query(`UPDATE cice.responses SET answers = $2, status = $3, over_quota = $4, quotas = $5,
    ended_at = now(), received_at = now() WHERE id = $1 AND status = 'partial'`,
  [own.id, body.answers, run.status, run.status === 'over_quota', quotas]);
  // Another tab finished it while this one waited for the lock.
  if (!finished.rowCount) return responded();
  return json({ ok: true, status: run.status });
}

// `client` runs as cice_public with cice.link_token set to `token`.
export async function handlePublic(request, client, token, action) {
  try {
    const link = await linkState(client);
    if (!link) return notFound();
    // Closed by a researcher, or past the end of its closing date.
    const ends = closedAt({ closes: link.closes });
    if (link.status === 'closed' || (ends && ends.getTime() <= Date.now())) return closed();
    if (!action && request.method === 'GET') return await getSurvey(client, link);
    if (action === 'start' && request.method === 'POST') return await start(request, client, link, token);
    if (action === 'save' && request.method === 'POST') return await save(request, client, link);
    return fail(404, 'not_found', 'This was not found.');
  } catch (error) {
    if (error instanceof BadRequest) {
      return error.tooLarge ? fail(413, 'too_large', 'This is too much data for one request.') : invalid();
    }
    throw error;
  }
}
