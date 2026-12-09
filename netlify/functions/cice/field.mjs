import { checkAnswers, flow, quotaFor } from '../../../src/cice/logic.mjs';
import { bodyOf, closedAt, fail, json } from './http.mjs';

// Field tablets and survey progress (contract "API shape" draft 3 on GRE-7883, section 6, "Field tablet (offline)").
// Interviewers download the surveys they are on and sync finished interviews; each interview keeps the UUID the
// tablet gave it, so a retried sync is a no-op. The server re-runs the engine and stores its own status.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEVICE = /^[A-Za-z0-9_.:-]{1,100}$/;
const SYNC_LIMIT = 1_000_000;
export const MAX_INTERVIEWS = 50;
const FINISHED = ['complete', 'screened_out', 'over_quota'];
const DAY = 86_400_000;
// Interviews started while a survey was open are accepted for this long after it closes.
export const LATE_SYNC_DAYS = 7;

const notFound = () => fail(404, 'not_found', 'This was not found.');
const forbidden = () => fail(403, 'forbidden', 'Your role cannot do this.');
const invalid = error => fail(400, 'invalid_request', error);
const errorsOf = problems => problems.filter(problem => problem.severity === 'error');

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const time = value => (typeof value === 'string' && value.length <= 40 ? Date.parse(value) : NaN);
const between = (value, low, high) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;

// A reason the tablet can show for an interview that is not shaped like one; null when it is.
export function interviewProblem(item) {
  if (!UUID.test(item.surveyId ?? '')) return 'The interview has no survey.';
  if (!Number.isSafeInteger(item.version) || item.version < 1) return 'The interview has no survey version.';
  if (!FINISHED.includes(item.status)) return 'Only finished interviews can be synced.';
  const started = time(item.startedAt);
  const ended = time(item.endedAt);
  if (Number.isNaN(started) || Number.isNaN(ended) || started > ended) return 'The start and end times are not valid.';
  if (!isObject(item.consent) || item.consent.given !== true || Number.isNaN(time(item.consent.at))) {
    return 'The interview has no record of consent.';
  }
  if (!isObject(item.answers)) return 'The interview has no answers.';
  return null;
}

// GPS is kept only when the survey version asks for it and the respondent agreed.
export function keptGps(definition, item) {
  const gps = item.gps;
  if (definition?.consent?.gps !== true || item.consent?.gps !== true || !isObject(gps)) return null;
  if (!between(gps.lat, -90, 90) || !between(gps.lng, -180, 180)) return null;
  return { lat: gps.lat, lng: gps.lng, ...(between(gps.accuracy, 0, 1_000_000) ? { accuracy: gps.accuracy } : {}) };
}

// The server's verdict on a finished interview: { status } or { problems }. `counts` are the server's quota counts.
export function judge(definition, item, counts) {
  let run = flow(definition, item.answers, counts, { done: true });
  let problems = errorsOf(checkAnswers(definition, item.answers));
  if (problems.length && run.status === 'over_quota') {
    // Stopped where the full quota ended it: the questions after that point are not needed.
    const counted = errorsOf(checkAnswers(definition, item.answers, counts));
    if (!counted.length) problems = counted;
  }
  if (item.status === 'over_quota' && run.status !== 'over_quota' && (problems.length || run.status === 'in_progress')) {
    // The tablet stopped at a quota that is not full on the server yet (another of its interviews was refused, say).
    // Accept the stop as over quota if the answers fit it; it then counts towards no quota.
    const full = Object.fromEntries((definition.quotas ?? []).map(quota => [quota.id, quota.target]));
    const stopped = flow(definition, item.answers, full, { done: true });
    if (stopped.status === 'over_quota' && !errorsOf(checkAnswers(definition, item.answers, full)).length) {
      run = stopped;
      problems = [];
    }
  }
  if (run.status === 'in_progress') problems.push({ severity: 'error', path: 'answers', message: 'The interview is not finished.' });
  return problems.length ? { problems } : { status: run.status };
}

async function assignments(client) {
  const { rows } = await client.query(`SELECT s.id, s.name, s.closes::text AS closes, s.closed_at, s.target,
      v.number, v.hash, v.definition, cice.quota_counts(s.id) AS quota_counts
    FROM cice.surveys s
    JOIN cice.team t ON t.survey_id = s.id AND t.member_id = cice.me() AND t.role = 'interviewer'
    JOIN LATERAL (SELECT number, hash, definition FROM cice.versions WHERE survey_id = s.id ORDER BY number DESC LIMIT 1) v ON true
    WHERE s.status = 'live' ORDER BY s.name, s.id`);
  const now = Date.now();
  const open = row => { const ends = closedAt(row); return !ends || ends.getTime() > now; };
  return json(rows.filter(open).map(row => ({
    surveyId: row.id, name: row.name, closes: row.closes, target: row.target,
    version: row.number, hash: row.hash, definition: row.definition, quotaCounts: row.quota_counts,
  })));
}

async function sync(request, client) {
  const body = await bodyOf(request, SYNC_LIMIT);
  if (!DEVICE.test(body.deviceId ?? '') || !Number.isSafeInteger(body.pendingCount) || body.pendingCount < 0 ||
      body.pendingCount > 1_000_000 || !Array.isArray(body.interviews) || body.interviews.some(item => !isObject(item))) {
    return invalid('Send deviceId, pendingCount and a list of interviews.');
  }
  if (body.interviews.length > MAX_INTERVIEWS) {
    return fail(413, 'too_large', `Send at most ${MAX_INTERVIEWS} interviews at a time.`);
  }
  const items = body.interviews.map(item => ({ ...item, uuid: typeof item.uuid === 'string' ? item.uuid.toLowerCase() : '' }));
  if (items.some(item => !UUID.test(item.uuid))) return invalid('Every interview needs its uuid.');

  // The surveys this batch names that I can see, and whether I interview on them.
  const surveyIds = [...new Set(items.map(item => item.surveyId).filter(id => UUID.test(id ?? '')))];
  const surveys = new Map((await client.query(`SELECT id, status, closes::text AS closes, closed_at, cice.interviews_on(id) AS mine
    FROM cice.surveys WHERE id = ANY($1::uuid[])`, [surveyIds])).rows.map(row => [row.id, row]));
  // The same lock the web finish takes, so a tablet and a web respondent cannot both take a quota's last place.
  // Taken in one order, so two syncs never wait on each other in a circle.
  for (const id of [...surveys.keys()].filter(id => surveys.get(id).mine).sort()) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('cice.quota:' || $1))", [id]);
  }

  const definitions = new Map();
  const definitionOf = async (surveyId, number) => {
    const key = `${surveyId}:${number}`;
    if (!definitions.has(key)) {
      definitions.set(key, (await client.query('SELECT definition FROM cice.versions WHERE survey_id = $1 AND number = $2',
        [surveyId, number])).rows[0]?.definition ?? null);
    }
    return definitions.get(key);
  };
  const counts = new Map();
  const countsOf = async surveyId => {
    if (!counts.has(surveyId)) counts.set(surveyId, (await client.query('SELECT cice.quota_counts($1) AS counts', [surveyId])).rows[0].counts);
    return counts.get(surveyId);
  };
  const mineAlready = async uuid => (await client.query('SELECT 1 FROM cice.responses WHERE id = $1', [uuid])).rows.length > 0;

  const now = Date.now();
  const results = new Array(items.length);
  // Oldest interview first, so quota places go in the order the interviews ended.
  const order = items.map((item, index) => index).sort((a, b) => (time(items[a].endedAt) || 0) - (time(items[b].endedAt) || 0));
  for (const index of order) {
    const item = items[index];
    const reject = (reason, message, extra = {}) => { results[index] = { uuid: item.uuid, status: 'rejected', reason, message, ...extra }; };
    if (await mineAlready(item.uuid)) {
      results[index] = { uuid: item.uuid, status: 'duplicate' };
      continue;
    }
    const shape = interviewProblem(item);
    if (shape) { reject('invalid_interview', shape); continue; }
    const survey = surveys.get(item.surveyId);
    if (!survey?.mine) { reject('not_assigned', 'You are not an interviewer on this survey.'); continue; }
    const definition = await definitionOf(item.surveyId, item.version);
    if (!definition) { reject('unknown_version', 'This survey version is not on the server.'); continue; }
    const closing = closedAt(survey);
    if (closing && (time(item.startedAt) >= closing.getTime() || now > closing.getTime() + LATE_SYNC_DAYS * DAY)) {
      reject('closed', 'The survey had closed.');
      continue;
    }
    const quotaCounts = await countsOf(item.surveyId);
    const verdict = judge(definition, item, quotaCounts);
    if (verdict.problems) { reject('invalid_answers', 'Some answers do not fit the survey.', { problems: verdict.problems.slice(0, 20) }); continue; }
    const quotas = verdict.status === 'complete' ? quotaFor(definition, item.answers) : [];

    await client.query('SAVEPOINT interview');
    let inserted;
    try {
      inserted = await client.query(`INSERT INTO cice.responses(id, survey_id, version, channel, interviewer_id, device_id, status,
          over_quota, quotas, consent_at, started_at, ended_at, answers, gps)
        VALUES ($1, $2, $3, 'tablet', cice.me(), $4, $5, $6, $7, $8, $9, $10, $11, $12)
        ON CONFLICT (id) DO NOTHING RETURNING id`,
      [item.uuid, item.surveyId, item.version, body.deviceId, verdict.status, verdict.status === 'over_quota', quotas,
        new Date(time(item.consent.at)), new Date(time(item.startedAt)), new Date(time(item.endedAt)), item.answers,
        keptGps(definition, item)]);
      await client.query('RELEASE SAVEPOINT interview');
    } catch (error) {
      // Data Postgres refuses (a text answer with a NUL character, say) must not hold up the rest of the queue.
      await client.query('ROLLBACK TO SAVEPOINT interview');
      if (!/^2[23]/.test(error.code ?? '')) throw error;
      reject('invalid_interview', 'The server could not store this interview.');
      continue;
    }
    if (!inserted.rows.length) {
      // Another interview, not mine, already has this uuid.
      reject('invalid_interview', 'This interview id is already in use. Contact your supervisor.');
      continue;
    }
    for (const quota of quotas) quotaCounts[quota] = (quotaCounts[quota] ?? 0) + 1;
    results[index] = { uuid: item.uuid, status: 'accepted', outcome: verdict.status };
  }

  const synced = results.filter(result => result.status !== 'rejected').length;
  await client.query(`INSERT INTO cice.devices(device_id, member_id, last_sync_at, pending_count) VALUES ($1, cice.me(), now(), $2)
    ON CONFLICT (member_id, device_id) DO UPDATE SET last_sync_at = now(), pending_count = excluded.pending_count`,
  [body.deviceId, Math.max(0, body.pendingCount - synced)]);
  const { rows } = await client.query(`SELECT t.survey_id, cice.quota_counts(t.survey_id) AS counts FROM cice.team t
    WHERE t.member_id = cice.me() AND t.role = 'interviewer'`);
  return json({ results, quotaCounts: Object.fromEntries(rows.map(row => [row.survey_id, row.counts])) });
}

// `member` is the caller's active cice.members row. Only interviewers use the field routes.
export async function handleField(request, client, member, parts) {
  if (member.role !== 'interviewer') return forbidden();
  if (parts.length === 2 && parts[1] === 'assignments' && request.method === 'GET') return assignments(client);
  if (parts.length === 2 && parts[1] === 'sync' && request.method === 'POST') return sync(request, client);
  return notFound();
}

// GET /surveys/:id/progress for admins, researchers and the survey's supervisors (row-level security decides).
// `today` counts by the end time in Accra (UTC).
export async function handleProgress(client, surveyId) {
  const survey = (await client.query(`SELECT s.target,
      (SELECT definition FROM cice.versions v WHERE v.survey_id = s.id ORDER BY v.number DESC LIMIT 1) AS definition,
      cice.quota_counts(s.id) AS quota_counts,
      (SELECT count(*)::int FROM cice.responses r WHERE r.survey_id = s.id AND r.status = 'complete') AS achieved,
      (SELECT count(*)::int FROM cice.responses r WHERE r.survey_id = s.id AND r.status = 'over_quota') AS over_quota
    FROM cice.surveys s WHERE s.id = $1`, [surveyId])).rows[0];
  if (!survey) return notFound();
  const people = await client.query(`WITH people AS (
      SELECT member_id FROM cice.team WHERE survey_id = $1 AND role = 'interviewer'
      UNION SELECT interviewer_id FROM cice.responses WHERE survey_id = $1 AND interviewer_id IS NOT NULL)
    SELECT p.member_id, m.name,
      count(r.id) FILTER (WHERE r.status = 'complete' AND (r.ended_at AT TIME ZONE 'UTC')::date = (now() AT TIME ZONE 'UTC')::date)::int AS today,
      count(r.id) FILTER (WHERE r.status = 'complete')::int AS total,
      (SELECT max(d.last_sync_at) FROM cice.devices d WHERE d.member_id = p.member_id) AS last_sync_at
    FROM people p LEFT JOIN cice.members m ON m.id = p.member_id
    LEFT JOIN cice.responses r ON r.survey_id = $1 AND r.interviewer_id = p.member_id
    GROUP BY p.member_id, m.name ORDER BY m.name NULLS LAST, p.member_id`, [surveyId]);
  const devices = await client.query(`SELECT device_id, member_id, last_sync_at, pending_count FROM cice.devices
    WHERE member_id = ANY($1::uuid[]) ORDER BY last_sync_at DESC, device_id`, [people.rows.map(row => row.member_id)]);
  return json({
    achieved: survey.achieved, target: survey.target, overQuota: survey.over_quota,
    quotas: (survey.definition?.quotas ?? []).map(quota => ({
      id: quota.id, label: quota.label, target: quota.target, achieved: survey.quota_counts[quota.id] ?? 0,
    })),
    interviewers: people.rows.map(row => ({
      memberId: row.member_id, name: row.name ?? null, today: row.today, total: row.total, lastSyncAt: row.last_sync_at,
    })),
    devices: devices.rows.map(row => ({
      deviceId: row.device_id, memberId: row.member_id, lastSyncAt: row.last_sync_at, pending: row.pending_count,
    })),
  });
}
