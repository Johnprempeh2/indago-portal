// Runs the CICE field tablet and progress routes against a real database with row-level security. Needs
// CICE_TEST_DATABASE_URL pointing at a DISPOSABLE database with migrations 0001 to 0016 applied: it empties schema
// cice first. Skipped without it. Run it on its own (not in parallel with the other CICE database tests).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const url = process.env.CICE_TEST_DATABASE_URL;
const skip = !url && 'CICE_TEST_DATABASE_URL is not set';
process.env.DATABASE_URL ||= 'postgres://test:test@localhost:5432/test';
const { withCiceMember, withPublicLink } = await import('../cice.mjs');
const { handleCice } = await import('./api.mjs');
const { handlePublic } = await import('./public.mjs');

let pool;
const users = {};

async function call(who, method, path, body) {
  const request = new Request(`https://example.test/api/cice/${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const session = { user: { id: users[who].id, email: users[who].email } };
  const response = await withCiceMember(session, (client, member) => handleCice(request, client, member, path, {}), pool);
  return { status: response.status, body: await response.json() };
}

async function publicCall(method, token, action, body, ip = '192.0.2.30') {
  const request = new Request(`https://example.test/api/cice/public/${token}${action ? `/${action}` : ''}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await withPublicLink(token, ip, action, client => handlePublic(request, client, token, action), pool);
  return { status: response.status, body: await response.json() };
}

const definition = {
  schema: 1,
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch did you visit?', required: true,
      choices: [{ code: 1, label: 'Branch A' }, { code: 2, label: 'Branch B' }, { code: 3, label: 'Neither' }] },
    { id: 'q2', type: 'nps', text: 'How likely are you to recommend us?', required: true },
  ],
  rules: [{ id: 'R1', kind: 'end', after: 'q1', when: { question: 'q1', op: 'is', value: 3 }, status: 'screened_out' }],
  quotas: [{ id: 'Q1', label: 'Branch A', target: 2, when: { question: 'q1', op: 'is', value: 1 }, onFull: 'end' }],
  loops: [],
  consent: { text: 'Invented consent text for tests.', gps: true },
};

const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
let surveyId;
const interview = (answers, extra = {}) => ({
  uuid: randomUUID(), surveyId, version: 1, startedAt: minutesAgo(30), endedAt: minutesAgo(20), status: 'complete',
  consent: { given: true, at: minutesAgo(30), gps: true }, answers, gps: { lat: 5.6037, lng: -0.187, accuracy: 12 }, ...extra,
});
const sync = (who, interviews, extra = {}) =>
  call(who, 'POST', 'field/sync', { deviceId: `tablet-${who}`, pendingCount: interviews.length, interviews, ...extra });

test('CICE field tablets, sync and progress against Postgres', { skip }, async t => {
  pool = new pg.Pool({ connectionString: url });
  t.after(() => pool.end());
  await pool.query(`TRUNCATE cice.devices, cice.public_hits, cice.link_responses, cice.responses, cice.links, cice.audit,
    cice.versions, cice.team, cice.surveys, cice.members, cice.clients CASCADE`);
  for (const [key, role] of [['admin', 'admin'], ['researcher', 'researcher'], ['supervisor', 'supervisor'],
    ['otherSupervisor', 'supervisor'], ['ama', 'interviewer'], ['kofi', 'interviewer'], ['outsider', 'interviewer']]) {
    const row = await pool.query('INSERT INTO cice.members(email, name, role) VALUES ($1, $2, $3) RETURNING id',
      [`${key.toLowerCase()}@example.test`, `Test ${key}`, role]);
    users[key] = { id: `user-${key}`, email: `${key.toLowerCase()}@example.test`, memberId: row.rows[0].id };
  }
  const bank = (await call('admin', 'POST', 'clients', { name: 'Test Bank' })).body;
  const survey = (await call('researcher', 'POST', 'surveys', { clientId: bank.id, name: 'Branch CSAT', service: 'Retail', wave: 'Wave 1', target: 10 })).body;
  surveyId = survey.id;
  let rowVersion = (await call('researcher', 'PUT', `surveys/${surveyId}/draft`, { rowVersion: survey.rowVersion, definition })).body.rowVersion;
  rowVersion = (await call('researcher', 'POST', `surveys/${surveyId}/launch`, { rowVersion })).body.rowVersion;
  await call('researcher', 'PUT', `surveys/${surveyId}/team`, {
    interviewers: [users.ama.memberId, users.kofi.memberId], supervisors: [users.supervisor.memberId] });
  const link = (await call('researcher', 'POST', `surveys/${surveyId}/links`, { kind: 'open', channel: 'web', label: 'Lobby' })).body[0];

  await t.test('interviewers download the live surveys they are on; others cannot', async () => {
    const mine = await call('ama', 'GET', 'field/assignments');
    assert.equal(mine.status, 200);
    assert.equal(mine.body.length, 1);
    assert.deepEqual({ ...mine.body[0], definition: undefined, hash: undefined },
      { surveyId, name: 'Branch CSAT', closes: null, target: 10, version: 1, quotaCounts: {}, definition: undefined, hash: undefined });
    assert.equal(mine.body[0].definition.consent.gps, true);
    assert.deepEqual((await call('outsider', 'GET', 'field/assignments')).body, []);
    assert.equal((await call('supervisor', 'GET', 'field/assignments')).status, 403);
    assert.equal((await call('researcher', 'POST', 'field/sync', { deviceId: 'x', pendingCount: 0, interviews: [] })).status, 403);
  });

  let first;
  await t.test('a synced interview is stored once; a retried sync is a duplicate, not a second interview', async () => {
    first = interview({ q1: 2, q2: 9 });
    const res = await sync('ama', [first]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.results, [{ uuid: first.uuid, status: 'accepted', outcome: 'complete' }]);
    assert.deepEqual(res.body.quotaCounts, { [surveyId]: {} });
    const again = await sync('ama', [first, { ...first }]);
    assert.deepEqual(again.body.results.map(r => r.status), ['duplicate', 'duplicate']);
    const rows = (await pool.query('SELECT interviewer_id, channel, device_id, status, gps FROM cice.responses WHERE id = $1', [first.uuid])).rows;
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], { interviewer_id: users.ama.memberId, channel: 'tablet', device_id: 'tablet-ama', status: 'complete',
      gps: { lat: 5.6037, lng: -0.187, accuracy: 12 } });
  });

  await t.test('the server decides the outcome and refuses what does not fit, interview by interview', async () => {
    const noGps = interview({ q1: 2, q2: 3 }, { consent: { given: true, at: minutesAgo(30), gps: false } });
    const screened = interview({ q1: 3 }, { status: 'complete' });
    const bad = interview({ q1: 9, q2: 3 });
    const unfinished = interview({ q1: 2 });
    const noConsent = interview({ q1: 2, q2: 3 }, { consent: { given: false, at: minutesAgo(30) } });
    const oldVersion = interview({ q1: 2, q2: 3 }, { version: 7 });
    const res = await sync('ama', [noGps, screened, bad, unfinished, noConsent, oldVersion]);
    assert.deepEqual(res.body.results.map(r => [r.status, r.outcome ?? r.reason]), [
      ['accepted', 'complete'], ['accepted', 'screened_out'], ['rejected', 'invalid_answers'], ['rejected', 'invalid_answers'],
      ['rejected', 'invalid_interview'], ['rejected', 'unknown_version']]);
    assert.equal(res.body.results[2].problems[0].path, 'answers.q1');
    assert.equal((await pool.query('SELECT gps FROM cice.responses WHERE id = $1', [noGps.uuid])).rows[0].gps, null, 'no GPS without consent');
    const outsider = await sync('outsider', [interview({ q1: 2, q2: 3 })]);
    assert.equal(outsider.body.results[0].reason, 'not_assigned');
    // Another interviewer's uuid is never overwritten or revealed.
    const stolen = await sync('kofi', [{ ...first, answers: { q1: 1, q2: 0 } }]);
    assert.equal(stolen.body.results[0].reason, 'invalid_interview');
    assert.deepEqual((await pool.query('SELECT answers FROM cice.responses WHERE id = $1', [first.uuid])).rows[0].answers, { q1: 2, q2: 9 });
  });

  await t.test('the batch and body limits hold', async () => {
    const tooMany = await sync('ama', Array.from({ length: 51 }, () => interview({ q1: 2, q2: 1 })));
    assert.equal(tooMany.status, 413);
    assert.equal(tooMany.body.code, 'too_large');
    assert.equal((await sync('ama', [{ ...interview({ q1: 2, q2: 1 }), uuid: 'nope' }])).status, 400);
    assert.equal((await sync('ama', [], { deviceId: 'bad id with spaces' })).status, 400);
  });

  await t.test('quota places are shared by web and tablet, in the order interviews ended', async () => {
    const web = (await publicCall('POST', link.token, 'start', { consent: true })).body;
    assert.deepEqual((await publicCall('POST', link.token, 'save', { ...web, answers: { q1: 1, q2: 8 }, done: true })).body,
      { ok: true, status: 'complete' });
    const later = interview({ q1: 1, q2: 7 }, { endedAt: minutesAgo(1) });
    const earlier = interview({ q1: 1, q2: 6 }, { endedAt: minutesAgo(5) });
    // The tablet thought the quota was full and stopped at q1; the server agrees the answers fit that stop.
    const stopped = interview({ q1: 1 }, { status: 'over_quota', endedAt: minutesAgo(3) });
    const res = await sync('kofi', [later, earlier, stopped]);
    assert.deepEqual(res.body.results.map(r => r.outcome), ['over_quota', 'complete', 'over_quota']);
    assert.deepEqual(res.body.quotaCounts[surveyId], { Q1: 2 });
    assert.deepEqual((await publicCall('GET', link.token)).body.quotaCounts, { Q1: 2 });
    const rows = (await pool.query('SELECT id, quotas, over_quota FROM cice.responses WHERE id = ANY($1::uuid[])', [[later.uuid, stopped.uuid]])).rows;
    assert.ok(rows.every(row => row.over_quota && row.quotas.length === 0));
  });

  await t.test('supervisors on the team see progress; other roles and supervisors do not', async () => {
    const progress = await call('supervisor', 'GET', `surveys/${surveyId}/progress`);
    assert.equal(progress.status, 200);
    assert.equal(progress.body.achieved, 4);
    assert.equal(progress.body.target, 10);
    assert.equal(progress.body.overQuota, 2);
    assert.deepEqual(progress.body.quotas, [{ id: 'Q1', label: 'Branch A', target: 2, achieved: 2 }]);
    assert.deepEqual(progress.body.interviewers.map(i => [i.name, i.today, i.total]), [['Test ama', 2, 2], ['Test kofi', 1, 1]]);
    assert.ok(progress.body.interviewers.every(i => i.lastSyncAt));
    assert.deepEqual(progress.body.devices.map(d => [d.deviceId, d.pending]).sort(), [['tablet-ama', 4], ['tablet-kofi', 0]],
      'the four interviews refused earlier stay on the tablet');
    assert.equal((await call('otherSupervisor', 'GET', `surveys/${surveyId}/progress`)).status, 404);
    assert.equal((await call('ama', 'GET', `surveys/${surveyId}/progress`)).status, 403);
    const shown = (await call('researcher', 'GET', `surveys/${surveyId}`)).body;
    assert.equal(shown.achieved, 4);
    assert.deepEqual(shown.quotaCounts, { Q1: 2 });
    assert.equal((await call('researcher', 'GET', 'surveys')).body[0].achieved, 4);
  });

  await t.test('pending counts what the tablet still holds after this sync', async () => {
    const res = await sync('ama', [interview({ q1: 2, q2: 2 })], { pendingCount: 5 });
    assert.equal(res.body.results[0].status, 'accepted');
    const device = (await pool.query(`SELECT pending_count FROM cice.devices WHERE device_id = 'tablet-ama'`)).rows[0];
    assert.equal(device.pending_count, 4);
  });

  await t.test('row-level security holds even if a route forgets a check', async () => {
    const as = async (who, work) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE cice_app');
        await client.query("SELECT set_config('cice.user_id', $1, true)", [users[who].id]);
        await pool.query('UPDATE cice.members SET user_id = $1 WHERE id = $2 AND user_id IS NULL', [users[who].id, users[who].memberId]);
        return await work(client);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    };
    await as('kofi', async client => {
      const own = (await client.query('SELECT count(*)::int AS n FROM cice.responses')).rows[0].n;
      assert.equal(own, 3, 'only his own interviews');
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.devices')).rows[0].n, 1);
      assert.deepEqual((await client.query('SELECT cice.quota_counts($1) AS c', [surveyId])).rows[0].c, { Q1: 2 });
      await client.query('SAVEPOINT s');
      await assert.rejects(client.query(`INSERT INTO cice.responses(id, survey_id, version, channel, interviewer_id, status,
        consent_at, started_at, ended_at) VALUES (gen_random_uuid(), $1, 1, 'tablet', $2, 'complete', now(), now(), now())`,
      [surveyId, users.ama.memberId]), { code: '42501' }, 'not as another interviewer');
      await client.query('ROLLBACK TO s');
      await assert.rejects(client.query(`INSERT INTO cice.devices(device_id, member_id) VALUES ('x', $1)`, [users.ama.memberId]), { code: '42501' });
    });
    await as('outsider', async client => {
      assert.deepEqual((await client.query('SELECT cice.quota_counts($1) AS c', [surveyId])).rows[0].c, {}, 'no counts off the team');
      await assert.rejects(client.query(`INSERT INTO cice.responses(id, survey_id, version, channel, interviewer_id, status,
        consent_at, started_at, ended_at) VALUES (gen_random_uuid(), $1, 1, 'tablet', cice.me(), 'complete', now(), now(), now())`,
      [surveyId]), { code: '42501' }, 'not for a survey he is not on');
    });
    await as('supervisor', async client => {
      const names = (await client.query('SELECT name FROM cice.members ORDER BY name')).rows.map(r => r.name);
      assert.deepEqual(names, ['Test ama', 'Test kofi', 'Test supervisor'], 'only his team');
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.devices')).rows[0].n, 2);
    });
    await as('otherSupervisor', async client => {
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.devices')).rows[0].n, 0);
      assert.equal((await client.query('SELECT count(*)::int AS n FROM cice.team')).rows[0].n, 0);
    });
  });

  await t.test('closing: the closing date stops links and downloads; late syncs only for interviews started while open', async () => {
    const shown = (await call('researcher', 'GET', `surveys/${surveyId}`)).body;
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    rowVersion = (await call('researcher', 'PATCH', `surveys/${surveyId}`, { rowVersion: shown.rowVersion, closes: yesterday })).body.rowVersion;
    const gone = await publicCall('GET', link.token);
    assert.equal(gone.status, 410);
    assert.equal(gone.body.code, 'closed');
    assert.deepEqual((await call('ama', 'GET', 'field/assignments')).body, []);
    const beforeClose = interview({ q1: 2, q2: 5 }, { startedAt: `${yesterday}T10:00:00Z`, endedAt: `${yesterday}T10:20:00Z`,
      consent: { given: true, at: `${yesterday}T10:00:00Z` } });
    const afterClose = interview({ q1: 2, q2: 5 }, { startedAt: minutesAgo(10), endedAt: minutesAgo(5) });
    const res = await sync('ama', [beforeClose, afterClose]);
    assert.deepEqual(res.body.results.map(r => r.status === 'accepted' ? 'accepted' : r.reason), ['accepted', 'closed']);

    rowVersion = (await call('researcher', 'PATCH', `surveys/${surveyId}`, { rowVersion, closes: null })).body.rowVersion;
    await call('researcher', 'PATCH', `surveys/${surveyId}`, { rowVersion, status: 'closed' });
    const stamp = (await pool.query('SELECT closed_at FROM cice.surveys WHERE id = $1', [surveyId])).rows[0].closed_at;
    assert.ok(stamp instanceof Date);
    await assert.rejects(pool.query('UPDATE cice.surveys SET closed_at = NULL WHERE id = $1', [surveyId]), { code: '23514' });
    const started = interview({ q1: 2, q2: 4 }, { startedAt: minutesAgo(10), endedAt: minutesAgo(1) });
    const tooLate = interview({ q1: 2, q2: 4 }, { startedAt: new Date(Date.now() + 60_000).toISOString(), endedAt: new Date(Date.now() + 120_000).toISOString() });
    const closedSync = await sync('ama', [started, tooLate]);
    assert.deepEqual(closedSync.body.results.map(r => r.status === 'accepted' ? 'accepted' : r.reason), ['accepted', 'closed']);
  });
});
