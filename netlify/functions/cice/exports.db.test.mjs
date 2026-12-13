// Runs the CICE export routes and the background build against a real database with row-level security. Needs
// CICE_TEST_DATABASE_URL pointing at a DISPOSABLE database with migrations 0001 to 0021 applied: it empties schema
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
const { buildExport, expireExports } = await import('./exports.mjs');

let pool;
const users = {};
const started = [];
let startWorks = true;
// Stands in for the Netlify Blobs store.
const files = new Map();
const store = {
  async set(key, bytes) { files.set(key, Buffer.from(bytes)); },
  async get(key) { return files.has(key) ? new Blob([files.get(key)]).stream() : null; },
  async delete(key) { files.delete(key); },
};
const deps = { startExport: async id => { started.push(id); return startWorks; }, exportStore: () => store };

const session = who => ({ user: { id: users[who].id, email: users[who].email } });
async function raw(who, method, path, body) {
  const request = new Request(`https://example.test/api/cice/${path}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return withCiceMember(session(who), (client, member) => handleCice(request, client, member, path, deps), pool);
}
async function call(who, method, path, body) {
  const response = await raw(who, method, path, body);
  return { status: response.status, body: await response.json() };
}
// The background build, as `who`.
const build = (who, exportId) => buildExport(exportId, async work => {
  const result = await withCiceMember(session(who), client => work(client), pool);
  if (result instanceof Response) throw new Error('Export database step failed.');
  return result;
}, store);

async function publicCall(method, token, action, body) {
  const request = new Request(`https://example.test/api/cice/public/${token}${action ? `/${action}` : ''}`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await withPublicLink(token, '192.0.2.40', action, client => handlePublic(request, client, token, action), pool);
  return { status: response.status, body: await response.json() };
}

// Invented survey: no client data.
const definition = {
  schema: 1,
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch did you visit?', required: true,
      choices: [{ code: 1, label: 'Branch A' }, { code: 2, label: 'Branch B' }] },
    { id: 'q2', type: 'nps', text: 'How likely are you to recommend us?', required: true },
    { id: 'q3', type: 'comment', text: 'Anything else?' },
  ],
  rules: [], quotas: [], loops: [],
  consent: { text: 'Invented consent text for tests.', gps: true },
};
const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000).toISOString();

test('CICE exports against Postgres', { skip }, async t => {
  pool = new pg.Pool({ connectionString: url });
  t.after(() => pool.end());
  await pool.query(`TRUNCATE cice.exports, cice.devices, cice.public_hits, cice.link_responses, cice.responses, cice.links,
    cice.audit, cice.versions, cice.team, cice.surveys, cice.members, cice.clients CASCADE`);
  for (const [key, role] of [['admin', 'admin'], ['researcher', 'researcher'], ['supervisor', 'supervisor'],
    ['otherSupervisor', 'supervisor'], ['ama', 'interviewer']]) {
    const row = await pool.query('INSERT INTO cice.members(email, name, role) VALUES ($1, $2, $3) RETURNING id',
      [`${key.toLowerCase()}@example.test`, `Test ${key}`, role]);
    users[key] = { id: `user-${key}`, email: `${key.toLowerCase()}@example.test`, memberId: row.rows[0].id };
  }
  const bank = (await call('admin', 'POST', 'clients', { name: 'Test Bank' })).body;
  const viewer = await pool.query(`INSERT INTO cice.members(email, name, role, client_id) VALUES ('viewer@example.test', 'Test viewer',
    'client_viewer', $1) RETURNING id`, [bank.id]);
  users.viewer = { id: 'user-viewer', email: 'viewer@example.test', memberId: viewer.rows[0].id };

  const survey = (await call('researcher', 'POST', 'surveys', { clientId: bank.id, name: 'Branch CSAT', service: 'Retail', wave: 'Wave 1' })).body;
  const surveyId = survey.id;
  const draft = (await call('researcher', 'POST', 'surveys', { clientId: bank.id, name: 'Not launched', service: 'Retail', wave: 'Wave 1' })).body;
  let rowVersion = (await call('researcher', 'PUT', `surveys/${surveyId}/draft`, { rowVersion: survey.rowVersion, definition })).body.rowVersion;
  await call('researcher', 'POST', `surveys/${surveyId}/launch`, { rowVersion });
  await call('researcher', 'PUT', `surveys/${surveyId}/team`, { interviewers: [users.ama.memberId], supervisors: [users.supervisor.memberId] });
  const interview = answers => ({ uuid: randomUUID(), surveyId, version: 1, startedAt: minutesAgo(30), endedAt: minutesAgo(20),
    status: 'complete', consent: { given: true, at: minutesAgo(30), gps: true }, answers, gps: { lat: 5.6, lng: -0.18 } });
  const synced = await call('ama', 'POST', 'field/sync', { deviceId: 'tablet-ama', pendingCount: 2,
    interviews: [interview({ q1: 1, q2: 9, q3: '=1+1' }), interview({ q1: 2, q2: 4 })] });
  assert.deepEqual(synced.body.results.map(r => r.status), ['accepted', 'accepted']);
  const link = (await call('researcher', 'POST', `surveys/${surveyId}/links`, { kind: 'open', channel: 'web', label: 'Lobby' })).body[0];
  const web = (await publicCall('POST', link.token, 'start', { consent: true })).body;
  await publicCall('POST', link.token, 'save', { ...web, answers: { q1: 2, q2: 10, q3: 'Kind staff, "quick"' }, done: true });
  await publicCall('POST', link.token, 'start', { consent: true, resumeKey: undefined }); // a second browser: left partial

  let csvExport;
  await t.test('a researcher asks for a CSV, the background build makes it, and the download is the file', async () => {
    const asked = await call('researcher', 'POST', `surveys/${surveyId}/exports`, { format: 'csv', labels: 'labels' });
    assert.equal(asked.status, 202);
    csvExport = asked.body.exportId;
    assert.deepEqual(started, [csvExport], 'the build starts after commit');
    assert.equal((await call('researcher', 'GET', `exports/${csvExport}`)).body.status, 'building');
    assert.equal((await call('researcher', 'GET', `exports/${csvExport}/file`)).body.code, 'not_ready');

    assert.equal(await build('admin', csvExport), 'skipped', 'only the member who asked builds it');
    assert.equal(await build('researcher', csvExport), 'ready');
    assert.equal(await build('researcher', csvExport), 'skipped', 'a repeated call never builds twice');
    const status = await call('researcher', 'GET', `exports/${csvExport}`);
    assert.equal(status.body.status, 'ready');
    assert.equal(status.body.rows, 3, 'finished responses only; the partial one is left out');
    assert.equal(status.body.downloadUrl, `/api/cice/exports/${csvExport}/file`);

    const file = await raw('researcher', 'GET', `exports/${csvExport}/file`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(file.headers.get('content-disposition'), 'attachment; filename="branch-csat-wave-1-all.csv"');
    const bytes = Buffer.from(await file.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf', 'UTF-8 byte-order mark for Excel');
    const lines = bytes.subarray(3).toString('utf8').trim().split('\r\n');
    assert.equal(lines.length, 4);
    assert.equal(lines[0], 'response_id,channel,status,version,interviewer,started_at,ended_at,gps_lat,gps_lng,gps_accuracy,q1,q2,q3');
    assert.ok(lines.some(line => line.includes(',Tablet,Complete,1,Test ama,') && line.endsWith(",Branch A,9,'=1+1")));
    assert.ok(lines.some(line => line.includes(',Web link,Complete,1,,') && line.endsWith(',Branch B,10,"Kind staff, ""quick"""')));
  });

  await t.test('an SPSS export of one version, and the audit trail of both', async () => {
    const asked = await call('admin', 'POST', `surveys/${surveyId}/exports`, { format: 'sav', version: 1 });
    assert.equal(asked.status, 202);
    assert.equal(await build('admin', asked.body.exportId), 'ready');
    const file = await raw('admin', 'GET', `exports/${asked.body.exportId}/file`);
    assert.equal(file.headers.get('content-disposition'), 'attachment; filename="branch-csat-wave-1-v1.sav"');
    const bytes = Buffer.from(await file.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString(), '$FL2');
    assert.equal(bytes.readInt32LE(80), 3, 'three cases');
    const changes = (await call('researcher', 'GET', `surveys/${surveyId}/changes`)).body.map(change => change.what);
    assert.deepEqual(changes.slice(0, 4), ['Downloaded the SPSS export', 'Started a coded SPSS export of version 1',
      'Downloaded the CSV export', 'Started a labelled CSV export of every version']);
  });

  await t.test('supervisors export their own surveys; interviewers and client viewers never do', async () => {
    const asked = await call('supervisor', 'POST', `surveys/${surveyId}/exports`, { format: 'csv' });
    assert.equal(asked.status, 202);
    assert.equal(await build('supervisor', asked.body.exportId), 'ready');
    assert.equal((await raw('supervisor', 'GET', `exports/${asked.body.exportId}/file`)).status, 200);
    assert.equal((await call('supervisor', 'GET', `exports/${csvExport}`)).status, 404, 'not another member\'s export');
    assert.equal((await call('researcher', 'GET', `exports/${asked.body.exportId}`)).body.status, 'ready', 'builders see every export');
    assert.equal((await call('otherSupervisor', 'POST', `surveys/${surveyId}/exports`, { format: 'csv' })).status, 404);
    assert.equal((await call('otherSupervisor', 'GET', `exports/${asked.body.exportId}`)).status, 404);
    assert.equal((await call('ama', 'POST', `surveys/${surveyId}/exports`, { format: 'csv' })).status, 403);
    assert.equal((await call('ama', 'GET', `exports/${csvExport}`)).status, 403);
    assert.equal((await call('viewer', 'GET', `exports/${csvExport}/file`)).status, 403);
    // Row-level security holds even past the route checks.
    await assert.rejects(pool.query(`SET ROLE cice_app; SELECT set_config('cice.user_id', 'user-ama', false);
      INSERT INTO cice.exports(survey_id, format, labels, created_by) VALUES ('${surveyId}', 'csv', 'codes', '${users.ama.memberId}')`),
    /row-level security/);
    await pool.query('RESET ROLE');
    const supervisorExports = await pool.query(`SELECT count(*)::int AS n FROM cice.audit WHERE actor = $1 AND action LIKE 'export%'`,
      [users.supervisor.memberId]);
    assert.equal(supervisorExports.rows[0].n, 2, 'the supervisor\'s request and download are audited');
  });

  await t.test('exports need a launched version, a running build, and never change once finished', async () => {
    assert.equal((await call('researcher', 'POST', `surveys/${draft.id}/exports`, { format: 'csv' })).status, 400);
    assert.equal((await call('researcher', 'POST', `surveys/${surveyId}/exports`, { format: 'csv', version: 7 })).status, 400);
    assert.equal((await call('researcher', 'POST', `surveys/${randomUUID()}/exports`, { format: 'csv' })).status, 404);
    startWorks = false;
    const refused = await call('researcher', 'POST', `surveys/${surveyId}/exports`, { format: 'csv' });
    startWorks = true;
    assert.deepEqual([refused.status, refused.body.code], [503, 'server_error']);
    await assert.rejects(pool.query(`UPDATE cice.exports SET status = 'failed', error = 'x', finished_at = now() WHERE id = $1`, [csvExport]),
      /finished exports cannot change/);
    await assert.rejects(pool.query('DELETE FROM cice.exports WHERE id = $1', [csvExport]), /exports cannot be deleted/);
  });

  await t.test('files are deleted after 30 days: the row stays, the download says expired, and the job is safe to run twice', async () => {
    const make = async () => {
      const id = (await call('researcher', 'POST', `surveys/${surveyId}/exports`, { format: 'csv' })).body.exportId;
      assert.equal(await build('researcher', id), 'ready');
      return id;
    };
    const [old, recent] = [await make(), await make()];
    // Test setup only: backdate the two files past the guard, as if they were built 31 and 29 days ago.
    await pool.query('ALTER TABLE cice.exports DISABLE TRIGGER guard_export_update');
    await pool.query(`UPDATE cice.exports SET finished_at = now() - interval '31 days' WHERE id = $1`, [old]);
    await pool.query(`UPDATE cice.exports SET finished_at = now() - interval '29 days' WHERE id = $1`, [recent]);
    await pool.query('ALTER TABLE cice.exports ENABLE TRIGGER guard_export_update');
    const keyOf = async id => (await pool.query('SELECT blob_key FROM cice.exports WHERE id = $1', [id])).rows[0].blob_key;
    const [oldKey, recentKey] = [await keyOf(old), await keyOf(recent)];
    assert.ok(files.has(oldKey) && files.has(recentKey));

    const first = await expireExports(pool, store);
    assert.equal(first.failed, 0);
    assert.ok(first.expired >= 1);
    assert.equal(files.has(oldKey), false, 'the 31-day-old file is deleted');
    assert.equal(files.has(recentKey), true, 'the 29-day-old file stays');
    const rowOf = async id => (await pool.query('SELECT status, blob_key, file_name, rows, expired_at FROM cice.exports WHERE id = $1', [id])).rows[0];
    const oldRow = await rowOf(old);
    assert.equal(oldRow.status, 'ready', 'the row stays as the record of the export');
    assert.ok(oldRow.expired_at);
    assert.equal((await rowOf(recent)).expired_at, null);

    const download = await call('researcher', 'GET', `exports/${old}/file`);
    assert.deepEqual([download.status, download.body.code], [410, 'expired']);
    assert.match(download.body.error, /deleted after 30 days\. Run the export again\./);
    const status = (await call('researcher', 'GET', `exports/${old}`)).body;
    assert.equal(status.status, 'expired');
    assert.ok(status.expiresAt);
    assert.equal((await raw('researcher', 'GET', `exports/${recent}/file`)).status, 200, 'the 29-day-old file still downloads');
    assert.equal((await call('researcher', 'GET', `exports/${recent}`)).body.status, 'ready');

    assert.deepEqual(await expireExports(pool, store), { expired: 0, failed: 0 }, 'a second run changes nothing');
    assert.deepEqual((await rowOf(old)).expired_at, oldRow.expired_at, 'the first expiry time is kept');
    assert.equal(files.has(recentKey), true);
  });

  await t.test('the guard lets a ready export be marked expired once, and nothing else', async () => {
    const id = (await pool.query(`SELECT id FROM cice.exports WHERE status = 'ready' AND expired_at IS NULL LIMIT 1`)).rows[0].id;
    await assert.rejects(pool.query(`UPDATE cice.exports SET expired_at = now(), rows = 0 WHERE id = $1`, [id]), /finished exports cannot change/);
    await pool.query('UPDATE cice.exports SET expired_at = now() WHERE id = $1', [id]);
    await assert.rejects(pool.query(`UPDATE cice.exports SET expired_at = now() + interval '1 day' WHERE id = $1`, [id]),
      /finished exports cannot change/, 'only once');
    await assert.rejects(pool.query(`UPDATE cice.exports SET expired_at = NULL WHERE id = $1`, [id]), /finished exports cannot change/);
    const failed = (await pool.query(`SELECT id FROM cice.exports WHERE status = 'failed' LIMIT 1`)).rows[0];
    if (failed) await assert.rejects(pool.query('UPDATE cice.exports SET expired_at = now() WHERE id = $1', [failed.id]), /finished exports cannot change/);
    // Members never set it: cice_app has no grant on expired_at.
    await assert.rejects(pool.query(`SET ROLE cice_app; SELECT set_config('cice.user_id', 'user-researcher', false);
      UPDATE cice.exports SET expired_at = now() WHERE status = 'building'`), /permission denied/);
    await pool.query('RESET ROLE');
  });
});
