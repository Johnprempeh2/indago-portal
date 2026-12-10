import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, can, navFor, rolesOf, routeOf } from './nav.mjs';
import { makeCiceApi } from './api.mjs';
import { fixtureMe, makeFixtureFetch } from './fixtures.mjs';

const me = (...roles) => ({ memberships: roles.map(role => ({ role, clientId: null })) });
const ids = member => navFor(member).map(item => item.id);

test('each role gets its own navigation', () => {
  assert.deepEqual(ids(me('admin')), ['surveys', 'results', 'fieldwork', 'exports', 'members', 'clients']);
  assert.deepEqual(ids(me('researcher')), ['surveys', 'results', 'fieldwork', 'exports']);
  assert.deepEqual(ids(me('supervisor')), ['surveys', 'results', 'fieldwork', 'exports']);
  assert.deepEqual(ids(me('interviewer')), ['tablet']);
  assert.deepEqual(ids(me('client_viewer')), ['dashboard']);
  assert.deepEqual(ids(me()), []);
  assert.deepEqual(ids(me('owner')), [], 'an unknown role gets nothing');
});

test('two roles merge without repeats, strongest first', () => {
  assert.deepEqual(rolesOf(me('interviewer', 'researcher')), ['researcher', 'interviewer']);
  assert.deepEqual(ids(me('interviewer', 'researcher')), ['surveys', 'results', 'fieldwork', 'exports', 'tablet']);
});

test('only admins and researchers create surveys; supervisors read', () => {
  assert.equal(can(me('admin'), 'createSurvey'), true);
  assert.equal(can(me('researcher'), 'createSurvey'), true);
  assert.equal(can(me('supervisor'), 'createSurvey'), false);
  assert.equal(can(me('supervisor'), 'readSurveys'), true);
  assert.equal(can(me('interviewer'), 'readSurveys'), false);
  assert.equal(can(me('client_viewer'), 'readSurveys'), false);
  assert.equal(can(me('admin'), 'somethingElse'), false);
});

test('paths map to screens under any base', () => {
  const id = '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001';
  assert.deepEqual(routeOf(BASE), { screen: 'surveys' });
  assert.deepEqual(routeOf(`${BASE}/`), { screen: 'surveys' });
  assert.deepEqual(routeOf(`${BASE}/new`), { screen: 'new' });
  assert.deepEqual(routeOf(`${BASE}/fieldwork`), { screen: 'fieldwork' });
  assert.deepEqual(routeOf(`${BASE}/${id.toUpperCase()}`), { screen: 'survey', id });
  assert.deepEqual(routeOf(`${BASE}/${id}/build`), { screen: 'build', id });
  assert.deepEqual(routeOf(`${BASE}/${id}/other`), { screen: 'surveys' });
  assert.deepEqual(routeOf(`${BASE}/not-a-survey`), { screen: 'surveys' });
  assert.deepEqual(routeOf('/demo/surveys/new', '/demo/surveys'), { screen: 'new' });
});

test('the API client sends the contract shapes and keeps the error code', async () => {
  const calls = [];
  const api = makeCiceApi(makeFixtureFetch({ role: 'researcher', calls }));
  assert.deepEqual(await api.me(), fixtureMe('researcher'));
  const [client] = await api.clients();
  const survey = await api.createSurvey({ clientId: client.id, name: ' Test ', service: 'Branch', wave: 'Wave 1', target: '120', closes: '' });
  assert.deepEqual(calls.at(-1), { method: 'POST', path: 'surveys', body: { clientId: client.id, name: ' Test ', service: 'Branch', wave: 'Wave 1', target: 120 } });
  assert.equal(survey.status, 'draft');
  assert.equal(survey.rowVersion, 1);
  assert.deepEqual((await api.survey(survey.id)).draft.definition.consent, { text: '', gps: false });
  await api.saveDraft(survey.id, { rowVersion: 1, definition: { schema: 1, questions: [] } });
  assert.deepEqual(calls.at(-1), { method: 'PUT', path: `surveys/${survey.id}/draft`, body: { rowVersion: 1, definition: { schema: 1, questions: [] } } });
  await assert.rejects(api.launch(survey.id, 2), error => error.status === 422 && error.code === 'invalid_definition' && error.problems.length > 0);
  await assert.rejects(api.saveDraft(survey.id, { rowVersion: 1, definition: { schema: 1, questions: [] } }), error => error.code === 'stale');
  const live = (await api.surveys({ status: 'live' }))[0];
  assert.equal((await api.version(live.id, 1)).number, 1);
  assert.deepEqual(calls.at(-1), { method: 'GET', path: `surveys/${live.id}/versions/1`, body: undefined });
  await api.newWave(live.id, { name: 'Next', wave: 'Wave 4', fromVersion: '1', target: '', closes: '2027-03-01' });
  assert.deepEqual(calls.at(-1).body, { name: 'Next', wave: 'Wave 4', fromVersion: 1, closes: '2027-03-01' });
  await api.surveys({ status: 'live', clientId: '' });
  assert.equal(calls.at(-1).path, 'surveys');
  assert.equal((await api.surveys({ status: 'live' })).every(s => s.status === 'live'), true);

  const viewer = makeCiceApi(makeFixtureFetch({ role: 'interviewer' }));
  await assert.rejects(viewer.surveys(), error => error.status === 403 && error.code === 'forbidden');
  const closed = makeCiceApi(makeFixtureFetch({ fail: 403 }));
  await assert.rejects(closed.me(), error => error.code === 'open_access');
  const down = makeCiceApi(async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(down.me(), error => error.code === 'offline' && error.status === 0);
  const broken = makeCiceApi(async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('not JSON'); } }));
  await assert.rejects(broken.me(), error => error.status === 502 && error.code === 'unknown');
});

test('the query string carries only the filters that are set', async () => {
  const urls = [];
  const api = makeCiceApi(async url => { urls.push(url); return { ok: true, status: 200, json: async () => [] }; });
  await api.surveys();
  await api.surveys({ clientId: 'c 1', status: 'draft' });
  assert.deepEqual(urls, ['/api/cice/surveys', '/api/cice/surveys?clientId=c+1&status=draft']);
});

test('client viewers call the client routes, and get 409 not_signed_off until a report is signed', async () => {
  const calls = [];
  const api = makeCiceApi(makeFixtureFetch({ role: 'client_viewer', calls }));
  const [wave3, wave2] = await api.clientSurveys();
  assert.equal(wave3.report, null);
  assert.deepEqual(wave2.report, { version: 1, signedAt: '2026-10-14T10:30:00Z' });
  await api.clientDashboard(wave3.id, 'q1');
  assert.equal(calls.at(-1).path, `client/surveys/${wave3.id}/dashboard`);
  await assert.rejects(api.clientReport(wave3.id, 'pptx'), error => error.status === 409 && error.code === 'not_signed_off');
  assert.ok((await api.clientReport(wave2.id, 'pptx')).blob);
  await assert.rejects(api.surveys(), error => error.code === 'forbidden', 'no staff routes');
  const staff = makeCiceApi(makeFixtureFetch({ role: 'researcher' }));
  await assert.rejects(staff.clientSurveys(), error => error.status === 403);
});

test('admins and researchers sign off a wave report on the GRE-8103 routes; supervisors only read its status', async () => {
  for (const role of ['admin', 'researcher', 'supervisor', 'interviewer', 'client_viewer']) {
    assert.equal(can(me(role), 'signReport'), ['admin', 'researcher'].includes(role), role);
  }
  const calls = [];
  const api = makeCiceApi(makeFixtureFetch({ role: 'researcher', calls }));
  const id = '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001';
  assert.deepEqual(await api.reportStatus(id), { signedOff: null, latestVersion: 2 });
  assert.equal(calls.at(-1).path, `surveys/${id}/report/status`);
  await assert.rejects(api.signOff(id, 1), error => error.status === 409 && error.code === 'stale');
  const signed = await api.signOff(id, 2);
  assert.deepEqual(calls.at(-1), { method: 'POST', path: `surveys/${id}/report/sign-off`, body: { version: 2 } });
  assert.equal(signed.signedOff.version, 2);
  assert.ok((await api.report(id, 'pdf')).blob);
  assert.deepEqual((await api.withdrawSignOff(id)).signedOff, null);
  assert.equal(calls.at(-1).method, 'DELETE');
  await assert.rejects(api.withdrawSignOff(id), error => error.status === 404 && error.code === 'not_signed_off');
  const supervisor = makeCiceApi(makeFixtureFetch({ role: 'supervisor' }));
  assert.equal((await supervisor.reportStatus('5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0002')).signedOff.by, null);
  await assert.rejects(supervisor.signOff(id, 2), error => error.status === 403);
});
