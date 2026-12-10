import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, can, navFor, rolesOf, routeOf } from './nav.mjs';
import { makeCiceApi } from './api.mjs';
import { fixtureMe, makeFixtureFetch } from './fixtures.mjs';

const me = (...roles) => ({ memberships: roles.map(role => ({ role, clientId: null })) });
const ids = member => navFor(member).map(item => item.id);

test('each role gets its own navigation', () => {
  assert.deepEqual(ids(me('admin')), ['surveys', 'fieldwork', 'exports', 'members', 'clients']);
  assert.deepEqual(ids(me('researcher')), ['surveys', 'fieldwork', 'exports']);
  assert.deepEqual(ids(me('supervisor')), ['surveys', 'fieldwork', 'exports']);
  assert.deepEqual(ids(me('interviewer')), ['tablet']);
  assert.deepEqual(ids(me('client_viewer')), ['dashboard']);
  assert.deepEqual(ids(me()), []);
  assert.deepEqual(ids(me('owner')), [], 'an unknown role gets nothing');
});

test('two roles merge without repeats, strongest first', () => {
  assert.deepEqual(rolesOf(me('interviewer', 'researcher')), ['researcher', 'interviewer']);
  assert.deepEqual(ids(me('interviewer', 'researcher')), ['surveys', 'fieldwork', 'exports', 'tablet']);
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
  assert.deepEqual(survey.draft.definition.consent, { text: '', gps: false });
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
