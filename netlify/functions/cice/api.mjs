import { createHash, randomBytes } from 'node:crypto';
import { SCHEMA, validate } from '../../../src/cice/logic.mjs';
import { BadRequest, bodyOf as readBody, fail, json } from './http.mjs';
import { handleClient, handleDashboard } from './dashboard.mjs';
import { handleField, handleProgress } from './field.mjs';
import { FORMAT_NAMES, createExport, handleExports } from './exports.mjs';
import { handleClientReport, handleReport, handleSignOff } from './report.mjs';

// Routes under /api/cice for signed-in CICE members (contract "API shape" draft 3 on GRE-7883, section 6).
// Row-level security in schema cice is the boundary; the role checks here give the screens clear answers.

export { fail, json };

const ROLES = ['admin', 'researcher', 'supervisor', 'interviewer', 'client_viewer'];
const BUILD = ['admin', 'researcher'];
const READ_SURVEYS = ['admin', 'researcher', 'supervisor'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BODY_LIMIT = 16_000;
const DRAFT_LIMIT = 600_000;

const notFound = () => fail(404, 'not_found', 'This was not found.');
const forbidden = () => fail(403, 'forbidden', 'Your role cannot do this.');
const invalid = (error = 'This request is not valid.') => fail(400, 'invalid_request', error);
const stale = () => fail(409, 'stale', 'Someone saved this survey since you opened it. Reload to see their changes.');
const closed = () => fail(409, 'survey_closed', 'This survey is closed and cannot change.');

const bodyOf = (request, limit = BODY_LIMIT) => readBody(request, limit);

const text = (value, max) => typeof value === 'string' && value.trim().length >= 1 && value.length <= max;
const optionalTarget = value => value === undefined || value === null || (Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000);
const optionalDate = value => value === undefined || value === null ||
  (typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().startsWith(value));
const rowVersionOk = value => Number.isSafeInteger(value) && value >= 1;

// Enough shape for a draft to be stored; `validate` runs in the builder and again at launch.
function isDraft(def) {
  if (!def || typeof def !== 'object' || Array.isArray(def) || def.schema !== SCHEMA || !Array.isArray(def.questions)) return false;
  for (const key of ['rules', 'quotas', 'loops']) if (def[key] !== undefined && !Array.isArray(def[key])) return false;
  return def.consent === undefined || (def.consent !== null && typeof def.consent === 'object' && !Array.isArray(def.consent));
}

export const emptyDraft = () => ({ schema: SCHEMA, questions: [], rules: [], quotas: [], loops: [], consent: { text: '', gps: false } });

// Stable JSON (sorted keys), so the hash of a definition does not depend on key order.
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
    : JSON.stringify(value);
export const definitionHash = def => createHash('sha256').update(canonical(def)).digest('hex');

const SURVEY_COLUMNS = `s.id, s.client_id, s.name, s.service, s.wave, s.status, s.closes::text AS closes, s.target,
  s.previous_survey_id, s.row_version, s.created_at, s.updated_at,
  (SELECT max(v.number) FROM cice.versions v WHERE v.survey_id = s.id) AS current_version,
  (SELECT count(*)::int FROM cice.responses r WHERE r.survey_id = s.id AND r.status = 'complete') AS achieved,
  (SELECT m.name FROM cice.members m WHERE m.id = s.created_by) AS owner`;

const surveyOut = row => ({
  id: row.id, clientId: row.client_id, name: row.name, service: row.service, wave: row.wave, status: row.status,
  closes: row.closes, target: row.target, achieved: row.achieved ?? 0, previousSurveyId: row.previous_survey_id,
  currentVersion: row.current_version ?? null, rowVersion: row.row_version, owner: row.owner ?? null,
  createdAt: row.created_at, updatedAt: row.updated_at,
});

const memberOut = row => ({
  id: row.id, email: row.email, name: row.name, role: row.role, clientId: row.client_id, active: row.active,
  signedInAt: row.signed_in_at,
});

const audit = (client, member, action, surveyId, detail = {}) => client.query(
  'INSERT INTO cice.audit(actor, action, survey_id, detail) VALUES ($1, $2, $3, $4)',
  [member.id, action, surveyId, detail]);

async function readSurvey(client, id) {
  return (await client.query(`SELECT ${SURVEY_COLUMNS} FROM cice.surveys s WHERE s.id = $1`, [id])).rows[0];
}

// Locks the survey row for a change. Returns a Response when the change cannot go ahead.
async function lockSurvey(client, id, rowVersion) {
  const row = (await client.query('SELECT id, status, row_version, draft FROM cice.surveys WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!row) return { refused: notFound() };
  if (row.status === 'closed') return { refused: closed() };
  if (rowVersion !== undefined && row.row_version !== rowVersion) return { refused: stale() };
  return { row };
}

async function latestVersion(client, surveyId) {
  return (await client.query(`SELECT number, definition FROM cice.versions WHERE survey_id = $1
    ORDER BY number DESC LIMIT 1`, [surveyId])).rows[0];
}

const CHANGE_TEXT = {
  create: () => 'Created the survey',
  draft: () => 'Saved the draft',
  launch: d => `Launched and locked version ${d.version}`,
  close: () => 'Closed the survey',
  settings: d => [d.target !== undefined && `Set the target to ${d.target ?? 'none'}`,
    d.closes !== undefined && `Set the closing date to ${d.closes ?? 'none'}`].filter(Boolean).join('; ') || 'Changed the settings',
  wave: d => `Started this wave from version ${d.fromVersion} of the previous wave`,
  links: d => `Made ${d.count} ${d.kind === 'single_use' ? 'single-use' : 'open'} ${d.channel === 'qr' ? 'QR' : 'web'} link${d.count === 1 ? '' : 's'}: ${d.label}`,
  link_on: d => `Switched on the link ${d.label}`,
  link_off: d => `Switched off the link ${d.label}`,
  export: d => `Started ${d.labels === 'labels' ? 'a labelled' : 'a coded'} ${FORMAT_NAMES[d.format] ?? ''} export of ${d.version ? `version ${d.version}` : 'every version'}`,
  export_download: d => `Downloaded the ${FORMAT_NAMES[d.format] ?? ''} export`,
  client_view: d => `Viewed the client dashboard${d.cut ? ` cut by ${d.cut}` : ''}`,
  report_download: d => `Downloaded the ${d.format === 'pdf' ? 'PDF' : 'PowerPoint'} report of version ${d.version}`,
  report_sign_off: d => `Signed off the report of version ${d.version} (${d.base} ${d.base === 1 ? 'response' : 'responses'})`,
  report_withdraw: d => `Withdrew the sign-off of the report of version ${d.version}`,
  team: d => `Set the team: ${d.interviewers} interviewer${d.interviewers === 1 ? '' : 's'}, ${d.supervisors} supervisor${d.supervisors === 1 ? '' : 's'}`,
};
export const describeChange = (action, detail = {}) => (CHANGE_TEXT[action] || (() => action))(detail);

async function handleSurveys(request, client, member, parts, url, deps) {
  const role = member.role;
  const [, id, sub, subId] = parts;
  if (parts.length === 1) {
    if (request.method === 'GET') {
      if (!READ_SURVEYS.includes(role)) return forbidden();
      const clientId = url.searchParams.get('clientId') || null;
      const status = url.searchParams.get('status') || null;
      if ((clientId && !UUID.test(clientId)) || (status && !['draft', 'live', 'closed'].includes(status))) return invalid();
      const { rows } = await client.query(`SELECT ${SURVEY_COLUMNS} FROM cice.surveys s
        WHERE ($1::uuid IS NULL OR s.client_id = $1) AND ($2::text IS NULL OR s.status = $2)
        ORDER BY s.created_at DESC LIMIT 500`, [clientId, status]);
      return json(rows.map(surveyOut));
    }
    if (request.method === 'POST') {
      if (!BUILD.includes(role)) return forbidden();
      const body = await bodyOf(request);
      if (!UUID.test(body.clientId ?? '') || !text(body.name, 200) || !text(body.service, 200) || !text(body.wave, 100) ||
          !optionalTarget(body.target) || !optionalDate(body.closes)) {
        return invalid('Give a client, a name, a service and a wave. Target is a whole number and the closing date is YYYY-MM-DD.');
      }
      const known = await client.query('SELECT 1 FROM cice.clients WHERE id = $1', [body.clientId]);
      if (!known.rows.length) return invalid('That client was not found.');
      const created = await client.query(`INSERT INTO cice.surveys(client_id, name, service, wave, target, closes, draft, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [body.clientId, body.name.trim(), body.service.trim(), body.wave.trim(), body.target ?? null, body.closes ?? null, emptyDraft(), member.id]);
      await audit(client, member, 'create', created.rows[0].id);
      return json(surveyOut(await readSurvey(client, created.rows[0].id)), 201);
    }
    return notFound();
  }

  if (!UUID.test(id)) return notFound();
  if (!READ_SURVEYS.includes(role)) return forbidden();

  if (parts.length === 2 && request.method === 'GET') {
    const survey = await client.query(`SELECT ${SURVEY_COLUMNS}, s.draft FROM cice.surveys s WHERE s.id = $1`, [id]);
    if (!survey.rows.length) return notFound();
    const versions = await client.query(`SELECT v.number, v.hash, v.locked_at, m.name AS locked_by
      FROM cice.versions v LEFT JOIN cice.members m ON m.id = v.locked_by WHERE v.survey_id = $1 ORDER BY v.number`, [id]);
    return json({
      ...surveyOut(survey.rows[0]),
      draft: { definition: survey.rows[0].draft },
      versions: versions.rows.map(v => ({ number: v.number, hash: v.hash, lockedAt: v.locked_at, lockedBy: v.locked_by })),
      quotaCounts: (await client.query('SELECT cice.quota_counts($1) AS counts', [id])).rows[0].counts,
    });
  }

  if (sub === 'versions' && parts.length === 4 && request.method === 'GET') {
    const number = Number(subId);
    if (!/^[1-9][0-9]{0,8}$/.test(subId)) return notFound();
    const { rows } = await client.query(`SELECT v.number, v.hash, v.locked_at, m.name AS locked_by, v.definition
      FROM cice.versions v LEFT JOIN cice.members m ON m.id = v.locked_by WHERE v.survey_id = $1 AND v.number = $2`, [id, number]);
    if (!rows.length) return notFound();
    const v = rows[0];
    return json({ number: v.number, hash: v.hash, lockedAt: v.locked_at, lockedBy: v.locked_by, definition: v.definition });
  }

  if (sub === 'progress' && parts.length === 3 && request.method === 'GET') return handleProgress(client, id);
  if (sub === 'dashboard' && parts.length === 3 && request.method === 'GET') return handleDashboard(client, id, url);
  if (sub === 'report' && parts.length === 3 && request.method === 'GET') return handleReport(client, member, id, url);
  if (sub === 'report' && parts.length === 4) return handleSignOff(request, client, member, id, subId, BUILD.includes(role));

  if (sub === 'changes' && parts.length === 3 && request.method === 'GET') {
    if (!BUILD.includes(role)) return forbidden();
    if (!await readSurvey(client, id)) return notFound();
    const { rows } = await client.query(`SELECT a.at, a.action, a.detail, m.name, m.email
      FROM cice.audit a JOIN cice.members m ON m.id = a.actor WHERE a.survey_id = $1 ORDER BY a.id DESC LIMIT 200`, [id]);
    return json(rows.map(row => ({ at: row.at, who: row.name || row.email, what: describeChange(row.action, row.detail) })));
  }

  if (sub === 'team' && parts.length === 3) {
    if (!BUILD.includes(role)) return forbidden();
    if (request.method === 'GET') {
      if (!await readSurvey(client, id)) return notFound();
      return json(await readTeam(client, id));
    }
    if (request.method === 'PUT') return putTeam(client, member, id, await bodyOf(request));
    return notFound();
  }

  if (sub === 'exports' && parts.length === 3 && request.method === 'POST') return createExport(request, client, member, id, deps);

  if (!BUILD.includes(role)) return request.method === 'GET' ? notFound() : forbidden();

  if (sub === 'links') return handleLinks(request, client, member, id, parts, url);

  if (parts.length === 2 && request.method === 'PATCH') {
    const body = await bodyOf(request);
    const keys = Object.keys(body).filter(key => key !== 'rowVersion');
    if (!rowVersionOk(body.rowVersion) || !keys.length || keys.some(key => !['target', 'closes', 'status'].includes(key)) ||
        !optionalTarget(body.target) || !optionalDate(body.closes) || (body.status !== undefined && body.status !== 'closed')) {
      return invalid('Send rowVersion and one or more of target, closes, or status "closed".');
    }
    const { row, refused } = await lockSurvey(client, id, body.rowVersion);
    if (refused) return refused;
    const updated = await client.query(`UPDATE cice.surveys SET
      target = CASE WHEN $2 THEN $3::integer ELSE target END,
      closes = CASE WHEN $4 THEN $5::date ELSE closes END,
      status = coalesce($6, status), row_version = row_version + 1, updated_at = now()
      WHERE id = $1 RETURNING row_version`,
    [id, 'target' in body, body.target ?? null, 'closes' in body, body.closes ?? null, body.status ?? null]);
    if ('target' in body || 'closes' in body) {
      await audit(client, member, 'settings', id, {
        ...('target' in body ? { target: body.target ?? null } : {}), ...('closes' in body ? { closes: body.closes ?? null } : {}),
      });
    }
    if (body.status === 'closed') await audit(client, member, 'close', id, { from: row.status });
    return json({ rowVersion: updated.rows[0].row_version });
  }

  if (sub === 'draft' && parts.length === 3 && request.method === 'PUT') {
    const body = await bodyOf(request, DRAFT_LIMIT);
    if (!rowVersionOk(body.rowVersion) || !isDraft(body.definition)) {
      return invalid('Send rowVersion and a definition with "schema": 1 and a questions list.');
    }
    const { refused } = await lockSurvey(client, id, body.rowVersion);
    if (refused) return refused;
    const updated = await client.query(`UPDATE cice.surveys SET draft = $2, row_version = row_version + 1, updated_at = now()
      WHERE id = $1 RETURNING row_version`, [id, body.definition]);
    await audit(client, member, 'draft', id);
    return json({ rowVersion: updated.rows[0].row_version });
  }

  if (sub === 'launch' && parts.length === 3 && request.method === 'POST') {
    const body = await bodyOf(request);
    if (!rowVersionOk(body.rowVersion)) return invalid('Send the rowVersion you are launching.');
    const { row, refused } = await lockSurvey(client, id, body.rowVersion);
    if (refused) return refused;
    const locked = await latestVersion(client, id);
    const problems = validate(row.draft, { locked: locked?.definition });
    if (problems.some(problem => problem.severity === 'error')) {
      return fail(422, 'invalid_definition', 'Fix the problems in the survey before launch.', { problems });
    }
    const number = (locked?.number ?? 0) + 1;
    const hash = definitionHash(row.draft);
    await client.query(`INSERT INTO cice.versions(survey_id, number, definition, hash, locked_by)
      VALUES ($1, $2, $3, $4, $5)`, [id, number, row.draft, hash, member.id]);
    const updated = await client.query(`UPDATE cice.surveys SET status = 'live', row_version = row_version + 1, updated_at = now()
      WHERE id = $1 RETURNING row_version`, [id]);
    await audit(client, member, 'launch', id, { version: number, hash });
    return json({ version: number, hash, rowVersion: updated.rows[0].row_version });
  }

  if (sub === 'waves' && parts.length === 3 && request.method === 'POST') {
    const body = await bodyOf(request);
    if (!text(body.name, 200) || !text(body.wave, 100) || !optionalTarget(body.target) || !optionalDate(body.closes) ||
        (body.fromVersion !== undefined && !(Number.isSafeInteger(body.fromVersion) && body.fromVersion >= 1))) {
      return invalid('Give a name and a wave. Target is a whole number, the closing date is YYYY-MM-DD and fromVersion a version number.');
    }
    const source = (await client.query('SELECT id, client_id, service FROM cice.surveys WHERE id = $1', [id])).rows[0];
    if (!source) return notFound();
    const version = (await client.query(`SELECT number, definition FROM cice.versions WHERE survey_id = $1
      AND ($2::integer IS NULL OR number = $2) ORDER BY number DESC LIMIT 1`, [id, body.fromVersion ?? null])).rows[0];
    if (!version) {
      return invalid(body.fromVersion === undefined ? 'Launch this survey before you start a new wave from it.'
        : `Version ${body.fromVersion} is not a locked version of this survey.`);
    }
    const created = await client.query(`INSERT INTO cice.surveys(client_id, name, service, wave, target, closes,
      previous_survey_id, draft, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [source.client_id, body.name.trim(), source.service, body.wave.trim(), body.target ?? null, body.closes ?? null,
      id, version.definition, member.id]);
    await audit(client, member, 'wave', created.rows[0].id, { from: id, fromVersion: version.number });
    return json(surveyOut(await readSurvey(client, created.rows[0].id)), 201);
  }

  return notFound();
}

const LINK_COLUMNS = `l.id, l.token, l.kind, l.channel, l.label, l.active, l.created_at,
  (SELECT count(*)::int FROM cice.responses r WHERE r.link_id = l.id AND r.status <> 'partial') AS responses`;
const linkOut = (row, url) => ({
  id: row.id, token: row.token, url: `${url.origin}/s/${row.token}`, kind: row.kind, channel: row.channel,
  label: row.label, active: row.active, responses: row.responses, createdAt: row.created_at,
});
// 24 random bytes: 32 URL-safe characters, too many to guess.
const newLinkToken = () => randomBytes(24).toString('base64url');

async function handleLinks(request, client, member, surveyId, parts, url) {
  const linkId = parts[3];
  if (parts.length === 3 && request.method === 'GET') {
    if (!await readSurvey(client, surveyId)) return notFound();
    const { rows } = await client.query(`SELECT ${LINK_COLUMNS} FROM cice.links l WHERE l.survey_id = $1 ORDER BY l.created_at, l.id`, [surveyId]);
    return json(rows.map(row => linkOut(row, url)));
  }
  if (parts.length === 3 && request.method === 'POST') {
    const body = await bodyOf(request);
    const count = body.count ?? 1;
    if (!['open', 'single_use'].includes(body.kind) || !['web', 'qr'].includes(body.channel) || !text(body.label, 200) ||
        !Number.isSafeInteger(count) || count < 1 || count > 500 || (body.kind === 'open' && count !== 1)) {
      return invalid('Give kind "open" or "single_use", channel "web" or "qr" and a label. Only single-use links take a count, up to 500.');
    }
    const { refused } = await lockSurvey(client, surveyId);
    if (refused) return refused;
    const { rows } = await client.query(`INSERT INTO cice.links(survey_id, token, kind, channel, label, created_by)
      SELECT $1, token, $2, $3, $4, $5 FROM unnest($6::text[]) AS t(token) RETURNING id, token`,
    [surveyId, body.kind, body.channel, body.label.trim(), member.id, Array.from({ length: count }, newLinkToken)]);
    await audit(client, member, 'links', surveyId, { count, kind: body.kind, channel: body.channel, label: body.label.trim() });
    return json(rows.map(row => ({ id: row.id, token: row.token, url: `${url.origin}/s/${row.token}` })), 201);
  }
  if (parts.length === 4 && request.method === 'PATCH') {
    if (!UUID.test(linkId)) return notFound();
    const body = await bodyOf(request);
    if (Object.keys(body).length !== 1 || typeof body.active !== 'boolean') return invalid('Send active: true or false.');
    const updated = await client.query('UPDATE cice.links SET active = $3 WHERE id = $1 AND survey_id = $2 RETURNING label',
      [linkId, surveyId, body.active]);
    if (!updated.rowCount) return notFound();
    await audit(client, member, body.active ? 'link_on' : 'link_off', surveyId, { linkId, label: updated.rows[0].label });
    const { rows } = await client.query(`SELECT ${LINK_COLUMNS} FROM cice.links l WHERE l.id = $1`, [linkId]);
    return json(linkOut(rows[0], url));
  }
  return notFound();
}

async function readTeam(client, surveyId) {
  const { rows } = await client.query(`SELECT t.member_id, t.role, m.name, m.email FROM cice.team t
    JOIN cice.members m ON m.id = t.member_id WHERE t.survey_id = $1 ORDER BY m.name, m.email`, [surveyId]);
  const pick = role => rows.filter(row => row.role === role).map(row => ({ memberId: row.member_id, name: row.name, email: row.email }));
  return { interviewers: pick('interviewer'), supervisors: pick('supervisor') };
}

async function putTeam(client, member, surveyId, body) {
  const lists = [body.interviewers, body.supervisors];
  if (lists.some(list => !Array.isArray(list) || list.length > 500 || list.some(item => !UUID.test(item ?? '')))) {
    return invalid('Send interviewers and supervisors as lists of member ids.');
  }
  const interviewers = [...new Set(body.interviewers)];
  const supervisors = [...new Set(body.supervisors)];
  if (interviewers.some(memberId => supervisors.includes(memberId))) return invalid('A member is either an interviewer or a supervisor on a survey, not both.');
  const { refused } = await lockSurvey(client, surveyId);
  if (refused) return refused;
  const { rows } = await client.query('SELECT id, role FROM cice.members WHERE id = ANY($1::uuid[]) AND active',
    [[...interviewers, ...supervisors]]);
  const roleOf = new Map(rows.map(row => [row.id, row.role]));
  if (interviewers.some(memberId => roleOf.get(memberId) !== 'interviewer') || supervisors.some(memberId => roleOf.get(memberId) !== 'supervisor')) {
    return invalid('Each interviewer and supervisor must be an active member with that role.');
  }
  await client.query('DELETE FROM cice.team WHERE survey_id = $1', [surveyId]);
  await client.query(`INSERT INTO cice.team(survey_id, member_id, role)
    SELECT $1, member_id, role FROM unnest($2::uuid[], $3::text[]) AS t(member_id, role)`,
  [surveyId, [...interviewers, ...supervisors], [...interviewers.map(() => 'interviewer'), ...supervisors.map(() => 'supervisor')]]);
  await audit(client, member, 'team', surveyId, { interviewers: interviewers.length, supervisors: supervisors.length });
  return json(await readTeam(client, surveyId));
}

async function handleMembers(request, client, member, parts, deps) {
  if (member.role !== 'admin') return forbidden();
  if (parts.length === 1 && request.method === 'GET') {
    const { rows } = await client.query(`SELECT id, email, name, role, client_id, active, signed_in_at
      FROM cice.members ORDER BY created_at, email`);
    return json(rows.map(memberOut));
  }
  if (parts.length === 1 && request.method === 'POST') {
    const body = await bodyOf(request);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!EMAIL.test(email) || email.length > 320 || !text(body.name, 200) || !ROLES.includes(body.role) ||
        (body.role === 'client_viewer') !== UUID.test(body.clientId ?? '')) {
      return invalid('Give an email, a name and a role. A client viewer also needs a client; other roles do not.');
    }
    if (body.role === 'client_viewer' && !(await client.query('SELECT 1 FROM cice.clients WHERE id = $1', [body.clientId])).rows.length) {
      return invalid('That client was not found.');
    }
    if ((await client.query('SELECT 1 FROM cice.members WHERE email = $1', [email])).rows.length) {
      return fail(409, 'exists', 'This email is already a member.');
    }
    const { rows } = await client.query(`INSERT INTO cice.members(email, name, role, client_id, invited_by)
      VALUES ($1, $2, $3, $4, $5) RETURNING id, email, name, role, client_id, active, signed_in_at`,
    [email, body.name.trim(), body.role, body.role === 'client_viewer' ? body.clientId : null, member.id]);
    await audit(client, member, 'member_invite', null, { memberId: rows[0].id, role: body.role });
    // The sign-in link is sent after commit: the sign-in check reads the member on its own connection.
    return { afterCommit: async () => json({ ...memberOut(rows[0]), inviteSent: await deps.sendInvite(email) }, 201) };
  }
  if (parts.length === 2 && request.method === 'PATCH') {
    if (!UUID.test(parts[1])) return notFound();
    const body = await bodyOf(request);
    const keys = Object.keys(body);
    if (!keys.length || keys.some(key => !['role', 'clientId', 'active'].includes(key)) ||
        (body.role !== undefined && !ROLES.includes(body.role)) || (body.active !== undefined && typeof body.active !== 'boolean') ||
        (body.clientId !== undefined && body.clientId !== null && !UUID.test(body.clientId))) {
      return invalid('Send one or more of role, clientId and active.');
    }
    const current = (await client.query('SELECT id, role, client_id FROM cice.members WHERE id = $1 FOR UPDATE', [parts[1]])).rows[0];
    if (!current) return notFound();
    if (current.id === member.id && (body.role !== undefined || body.active === false)) {
      return invalid('You cannot change your own role or switch yourself off. Ask another admin.');
    }
    const role = body.role ?? current.role;
    const clientId = role === 'client_viewer' ? (body.clientId !== undefined ? body.clientId : current.client_id) : null;
    if (role === 'client_viewer' && !clientId) return invalid('A client viewer needs a client.');
    if (role !== 'client_viewer' && body.clientId) return invalid('Only a client viewer has a client.');
    if (clientId && !(await client.query('SELECT 1 FROM cice.clients WHERE id = $1', [clientId])).rows.length) {
      return invalid('That client was not found.');
    }
    const { rows } = await client.query(`UPDATE cice.members SET role = $2, client_id = $3, active = coalesce($4, active)
      WHERE id = $1 RETURNING id, email, name, role, client_id, active, signed_in_at`, [current.id, role, clientId, body.active ?? null]);
    await audit(client, member, 'member_change', null, { memberId: current.id, role, active: rows[0].active });
    return json(memberOut(rows[0]));
  }
  return notFound();
}

async function handleClients(request, client, member, parts) {
  if (parts.length !== 1) return notFound();
  if (request.method === 'GET') {
    const { rows } = await client.query('SELECT id, name, accent, logo_url FROM cice.clients ORDER BY name');
    return json(rows.map(row => ({ id: row.id, name: row.name, brand: { logoUrl: row.logo_url, accent: row.accent } })));
  }
  if (request.method === 'POST') {
    if (member.role !== 'admin') return forbidden();
    const body = await bodyOf(request);
    if (!text(body.name, 200) || (body.accent !== undefined && !/^#[0-9a-fA-F]{6}$/.test(body.accent ?? ''))) {
      return invalid('Give a client name, and an accent colour like #1f4e79 if you want one.');
    }
    if ((await client.query('SELECT 1 FROM cice.clients WHERE lower(name) = lower($1)', [body.name.trim()])).rows.length) {
      return fail(409, 'exists', 'A client with this name already exists.');
    }
    const { rows } = await client.query(`INSERT INTO cice.clients(name, accent) VALUES ($1, coalesce($2, '#1f4e79'))
      RETURNING id, name, accent, logo_url`, [body.name.trim(), body.accent ?? null]);
    await audit(client, member, 'client_create', null, { clientId: rows[0].id });
    return json({ id: rows[0].id, name: rows[0].name, brand: { logoUrl: rows[0].logo_url, accent: rows[0].accent } }, 201);
  }
  return notFound();
}

// `member` is the caller's active cice.members row. Returns a Response, or { afterCommit } for work that must follow the commit.
export async function handleCice(request, client, member, route, deps = {}) {
  const url = new URL(request.url);
  const parts = route.split('/').filter(Boolean);
  try {
    if (parts[0] === 'me' && parts.length === 1 && request.method === 'GET') {
      return json({ userId: member.user_id, memberId: member.id, name: member.name, email: member.email,
        memberships: [{ role: member.role, clientId: member.client_id }] });
    }
    if (parts[0] === 'clients') return await handleClients(request, client, member, parts);
    if (parts[0] === 'members') return await handleMembers(request, client, member, parts, deps);
    if (parts[0] === 'surveys') return await handleSurveys(request, client, member, parts, url, deps);
    if (parts[0] === 'field') return await handleField(request, client, member, parts);
    if (parts[0] === 'exports') return await handleExports(request, client, member, parts, deps);
    if (parts[0] === 'client') return await handleClient(request, client, member, parts, url, { report: handleClientReport });
    return notFound();
  } catch (error) {
    if (error instanceof BadRequest) {
      return error.tooLarge ? fail(413, 'too_large', 'This is too much data for one request.') : invalid();
    }
    throw error;
  }
}
