import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExport, exportOut, fileNameOf } from './exports.mjs';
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
  assert.deepEqual(exportOut({ ...row(1), status: 'ready', rows: 4 }, now),
    { id, surveyId: id, format: 'csv', labels: 'codes', version: null, createdAt: row(1).created_at, status: 'ready', rows: 4,
      downloadUrl: `/api/cice/exports/${id}/file` });
  assert.equal(exportOut({ ...row(1), status: 'failed', error: 'Too big.' }, now).error, 'Too big.');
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
