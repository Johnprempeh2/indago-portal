import test from 'node:test';
import assert from 'node:assert/strict';
import { EXPORT_KEEP_DAYS, buildExport, expireExports, exportOut, fileNameOf } from './exports.mjs';
import { handleCice } from './api.mjs';
import { exportHandler } from '../cice-export-background.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const noDatabase = { query() { throw Error('database should not be reached'); } };
const member = role => ({ id: '11111111-1111-4111-8111-111111111111', user_id: 'u1', email: 'a@example.test', name: 'A', role, client_id: null });
const request = (method, path, body) => new Request(`https://example.test/api/cice/${path}`, {
  method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

test('interviewers and client viewers are refused exports before SQL', async () => {
  for (const role of ['interviewer', 'client_viewer']) {
    for (const [method, path, body] of [['POST', `surveys/${id}/exports`, { format: 'csv' }], ['GET', `exports/${id}`], ['GET', `exports/${id}/file`]]) {
      const response = await handleCice(request(method, path, body), noDatabase, member(role), path);
      assert.equal(response.status, 403, `${role} ${method} ${path}`);
    }
  }
});

test('a bad export request is 400 before SQL', async () => {
  for (const body of [{}, { format: 'xlsx' }, { format: 'csv', labels: 'words' }, { format: 'sav', version: 0 }, { format: 'csv', extra: 1 }]) {
    const response = await handleCice(request('POST', `surveys/${id}/exports`, body), noDatabase, member('researcher'), `surveys/${id}/exports`);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).code, 'invalid_request');
  }
  for (const path of ['exports/nope', `exports/${id}/other`]) {
    assert.equal((await handleCice(request('GET', path), noDatabase, member('admin'), path)).status, 404);
  }
});

test('the status shows a build that never started or ran too long as failed', () => {
  const now = Date.parse('2026-12-09T08:00:00Z');
  const row = minutes => ({ id, survey_id: id, format: 'csv', labels: 'codes', version: null, status: 'building',
    created_at: new Date(now - minutes * 60_000), started_at: null });
  assert.equal(exportOut(row(1), now).status, 'building');
  assert.equal(exportOut(row(3), now).status, 'failed');
  assert.equal(exportOut({ ...row(10), started_at: new Date(now) }, now).status, 'building');
  assert.equal(exportOut({ ...row(16), started_at: new Date(now) }, now).status, 'failed');
  assert.deepEqual(exportOut({ ...row(1), status: 'ready', rows: 4, finished_at: new Date(now) }, now),
    { id, surveyId: id, format: 'csv', labels: 'codes', version: null, createdAt: row(1).created_at, status: 'ready', rows: 4,
      expiresAt: '2027-01-08T08:00:00.000Z', downloadUrl: `/api/cice/exports/${id}/file` });
  assert.equal(exportOut({ ...row(1), status: 'failed', error: 'Too big.' }, now).error, 'Too big.');
});

const DAY = 86_400_000;
const readyRow = (daysOld, now, extra = {}) => ({ id, survey_id: id, format: 'csv', labels: 'codes', version: null, status: 'ready',
  blob_key: `${id}/${id}.csv`, file_name: 'x-all.csv', rows: 4, created_at: new Date(now - daysOld * DAY - 60_000),
  started_at: null, finished_at: new Date(now - daysOld * DAY), expired_at: null, ...extra });
const oneRow = row => ({ query: async () => ({ rows: [row] }) });

test('files are kept for 30 days: a 29-day-old file is ready, a 31-day-old one is expired', () => {
  assert.equal(EXPORT_KEEP_DAYS, 30);
  const now = Date.parse('2026-12-13T08:00:00Z');
  const kept = exportOut(readyRow(29, now), now);
  assert.equal(kept.status, 'ready');
  assert.equal(kept.expiresAt, '2026-12-14T08:00:00.000Z', 'one day left');
  const old = exportOut(readyRow(31, now), now);
  assert.equal(old.status, 'expired', 'expired even before the daily job has run');
  assert.equal(old.downloadUrl, undefined);
  assert.equal(old.error, 'This export file was deleted after 30 days. Run the export again.');
  assert.equal(exportOut(readyRow(1, now, { expired_at: new Date(now) }), now).status, 'expired', 'marked expired by the job');
});

test('downloading an expired export answers 410 "expired" without touching the store', async () => {
  const now = Date.now();
  const deps = { now: () => now, exportStore: () => { throw Error('store should not be reached'); } };
  for (const row of [readyRow(31, now), readyRow(2, now, { expired_at: new Date(now) })]) {
    const response = await handleCice(request('GET', `exports/${id}/file`), oneRow(row), member('researcher'), `exports/${id}/file`, deps);
    assert.equal(response.status, 410);
    assert.deepEqual(await response.json(), { error: 'This export file was deleted after 30 days. Run the export again.', code: 'expired' });
  }
  const fresh = await handleCice(request('GET', `exports/${id}`), oneRow(readyRow(29, now)), member('researcher'), `exports/${id}`, deps);
  assert.equal((await fresh.json()).status, 'ready');
});

test('the expiry job deletes each file before marking its row, and one failure does not stop the rest', async () => {
  const steps = [];
  const client = { async query(sql, params) {
    if (sql.startsWith('SELECT')) {
      steps.push(['select', params[0].toISOString()]);
      return { rows: [{ id: 'a', blob_key: 'a.csv' }, { id: 'b', blob_key: 'b.csv' }, { id: 'c', blob_key: 'c.csv' }] };
    }
    steps.push(['mark', params[0]]);
    return { rowCount: 1 };
  } };
  const store = { async delete(key) { if (key === 'b.csv') throw Object.assign(Error('blob store down'), { code: 'EBLOB' }); steps.push(['delete', key]); } };
  const logged = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await expireExports(client, store, Date.parse('2026-12-13T08:00:00Z')), { expired: 2, failed: 1 });
  } finally {
    console.error = logged;
  }
  assert.deepEqual(steps, [['select', '2026-11-13T08:00:00.000Z'], ['delete', 'a.csv'], ['mark', 'a'], ['delete', 'c.csv'], ['mark', 'c']],
    'b keeps its row unmarked, so the next run tries it again');
});

test('file names are plain ASCII from the survey name and wave', () => {
  assert.equal(fileNameOf({ name: 'Branch CSAT: Accra/Tema', wave: 'Wave 1' }, 2, 'sav'), 'branch-csat-accra-tema-wave-1-v2.sav');
  assert.equal(fileNameOf({ name: 'Ñandú résumé', wave: 'W2' }, null, 'csv'), 'nandu-resume-w2-all.csv');
  assert.equal(fileNameOf({ name: '***', wave: '' }, null, 'csv'), 'survey-all.csv');
});

test('the background build runs only for a signed-in member with a valid export id', async () => {
  const calls = [];
  const build = async (...args) => { calls.push(args); return 'ready'; };
  const signedIn = async () => ({ user: { id: 'u1', email: 'a@example.test' } });
  const call = (method = 'POST', query = `?id=${id}`, getSession = signedIn) => exportHandler(
    new Request(`https://example.test/.netlify/functions/cice-export-background${query}`, { method }),
    { getSession, member: async () => null, store: {}, build });
  assert.equal(await call('GET'), 'rejected');
  assert.equal(await call('POST', '?id=../x'), 'rejected');
  assert.equal(await call('POST', `?id=${id}`, async () => null), 'rejected');
  process.env.INDAGO_OPEN_ACCESS = 'true';
  try { assert.equal(await call(), 'rejected'); } finally { delete process.env.INDAGO_OPEN_ACCESS; }
  assert.equal(calls.length, 0);
  assert.equal(await call(), 'ready');
  assert.equal(calls[0][0], id);
});

test('a database failure while building marks the export failed with a fixed message', async () => {
  const updates = [];
  let step = 0;
  const transaction = async work => {
    step += 1;
    if (step === 2) throw new Error('Export database step failed.');
    return work({ query: async (sql, params) => {
      updates.push([sql.trim().split(/\s+/).slice(0, 5).join(' '), params]);
      return { rows: [{ id, survey_id: id, format: 'csv', labels: 'codes', version: null }] };
    } });
  };
  assert.equal(await buildExport(id, transaction, { set: async () => assert.fail('no file is stored') }), 'failed');
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[1][1], [id, 'The export could not be built. Try again.']);
});
