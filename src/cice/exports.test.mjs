import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkExport, exportRequest, exportableSurveys, fileNameOf, keepExports, keptExports, keptUntilText, pollDelay } from './exports.mjs';
import { makeCiceApi } from './api.mjs';
import { makeFixtureFetch } from './fixtures.mjs';

const surveys = [
  { id: 'a', status: 'live', currentVersion: 2 },
  { id: 'b', status: 'closed', currentVersion: 1 },
  { id: 'c', status: 'draft', currentVersion: null },
];

test('only launched surveys can be exported', () => {
  assert.deepEqual(exportableSurveys(surveys).map(s => s.id), ['a', 'b']);
});

test('the request matches the server contract', () => {
  assert.deepEqual(exportRequest({ format: 'csv', labels: 'labels', version: '' }), { format: 'csv', labels: 'labels' });
  assert.deepEqual(exportRequest({ format: 'csv', labels: 'codes', version: '2' }), { format: 'csv', labels: 'codes', version: 2 });
  assert.deepEqual(exportRequest({ format: 'sav', labels: 'labels', version: '' }), { format: 'sav', labels: 'codes' }, 'SPSS keeps codes with labels inside');
});

test('the form is checked before anything is sent', () => {
  assert.deepEqual(checkExport({ surveyId: 'a', version: '', format: 'csv', labels: 'codes' }, surveys), {});
  assert.deepEqual(Object.keys(checkExport({ surveyId: 'z', version: '', format: 'xls', labels: 'codes' }, surveys)), ['surveyId', 'format']);
  assert.deepEqual(Object.keys(checkExport({ surveyId: 'a', version: '3', format: 'csv', labels: 'x' }, surveys)), ['version', 'labels']);
});

test('polling slows down and the file name comes from the server', () => {
  assert.equal(pollDelay(0), 1500);
  assert.equal(pollDelay(60_000), 4000);
  assert.equal(pollDelay(600_000), 10_000);
  assert.equal(fileNameOf('attachment; filename="branch-wave-3-v2.csv"', 'x.csv'), 'branch-wave-3-v2.csv');
  assert.equal(fileNameOf('attachment; filename="../evil.csv"', 'x.csv'), 'x.csv', 'a path is never used as a name');
  assert.equal(fileNameOf(null, 'x.csv'), 'x.csv');
});

test('the tab keeps only export ids, and bad storage is ignored', () => {
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
  keepExports(storage, [{ id: '1', surveyId: 's', status: 'ready', rows: 9, format: 'csv' }]);
  assert.deepEqual(JSON.parse(map.get('cice-exports')), [{ id: '1', surveyId: 's' }]);
  assert.deepEqual(keptExports(storage), [{ id: '1', surveyId: 's' }]);
  map.set('cice-exports', '{not json');
  assert.deepEqual(keptExports(storage), []);
  assert.deepEqual(keptExports(undefined), []);
  assert.doesNotThrow(() => keepExports({ setItem() { throw new Error('full'); } }, []));
});

test('the fixture server answers exports as the real routes do', async () => {
  const calls = [];
  const api = makeCiceApi(makeFixtureFetch({ role: 'supervisor', calls }));
  const live = '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001';
  const { exportId } = await api.startExport(live, { format: 'csv', labels: 'labels', version: 2 });
  assert.equal((await api.exportStatus(exportId)).status, 'building');
  await assert.rejects(api.exportFile(exportId), { status: 409, code: 'not_ready' });
  const ready = await api.exportStatus(exportId);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.downloadUrl, `/api/cice/exports/${exportId}/file`);
  const file = await api.exportFile(exportId);
  assert.equal(fileNameOf(file.disposition, ''), 'branch-experience-wave-3-wave-3-v2.csv', 'named as the server names it: survey name, wave, version');
  assert.match(await file.blob.text(), /^response_id,channel,status,version,q1/);
  assert.deepEqual(calls[0], { method: 'POST', path: `surveys/${live}/exports`, body: { format: 'csv', labels: 'labels', version: 2 } });
  await assert.rejects(api.startExport(live, { format: 'xls' }), { status: 400, code: 'invalid_request' });
  await assert.rejects(api.startExport(live, { format: 'csv', version: 9 }), /Version 9 is not a locked version/);
  await assert.rejects(api.startExport('5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0003', { format: 'csv' }), /Launch this survey/);
  await assert.rejects(makeCiceApi(makeFixtureFetch({ role: 'interviewer' })).startExport(live, { format: 'csv' }), { status: 403 });
});

test('the keep date reads as a plain day, and nothing for a missing or bad date', () => {
  assert.equal(keptUntilText('2027-01-12T09:30:00Z'), 'Kept until 12 Jan 2027');
  assert.equal(keptUntilText(undefined), '');
  assert.equal(keptUntilText('not a date'), '');
});
