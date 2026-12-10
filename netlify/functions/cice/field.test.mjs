import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCice } from './api.mjs';
import { interviewProblem, judge, keptGps } from './field.mjs';
import { closedAt } from './http.mjs';

const noDatabase = { query() { throw Error('database should not be reached'); } };
const request = (method, path, body) => new Request(`https://example.test/api/cice/${path}`, {
  method, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
});
const member = role => ({ id: '11111111-1111-4111-8111-111111111111', user_id: 'u1', email: 'a@example.test', name: 'A', role, client_id: null });
const call = (role, method, path, body) => handleCice(request(method, path, body), noDatabase, member(role), path);

const definition = {
  schema: 1,
  questions: [
    { id: 'q1', type: 'single', text: 'Branch?', required: true, choices: [{ code: 1, label: 'A' }, { code: 2, label: 'B' }, { code: 3, label: 'None' }] },
    { id: 'q2', type: 'nps', text: 'Recommend?', required: true },
  ],
  rules: [{ id: 'R1', kind: 'end', after: 'q1', when: { question: 'q1', op: 'is', value: 3 }, status: 'screened_out' }],
  quotas: [{ id: 'Q1', label: 'A', target: 2, when: { question: 'q1', op: 'is', value: 1 }, onFull: 'end' }],
  loops: [],
  consent: { text: 'Invented.', gps: true },
};
const item = (extra = {}) => ({
  surveyId: '22222222-2222-4222-8222-222222222222', version: 1, status: 'complete',
  startedAt: '2026-12-01T10:00:00Z', endedAt: '2026-12-01T10:15:00Z', consent: { given: true, at: '2026-12-01T10:00:00Z', gps: true },
  answers: { q1: 2, q2: 9 }, ...extra,
});

test('only interviewers use the field routes, and the sync limits apply before SQL', async () => {
  for (const role of ['admin', 'researcher', 'supervisor', 'client_viewer']) {
    assert.equal((await call(role, 'GET', 'field/assignments')).status, 403, role);
    assert.equal((await call(role, 'POST', 'field/sync', {})).status, 403, role);
  }
  assert.equal((await call('interviewer', 'GET', 'field/other')).status, 404);
  const tooMany = await call('interviewer', 'POST', 'field/sync', { deviceId: 't1', pendingCount: 0, interviews: Array.from({ length: 51 }, () => ({})) });
  assert.equal(tooMany.status, 413);
  const huge = await call('interviewer', 'POST', 'field/sync', { deviceId: 't1', pendingCount: 0, interviews: [{ answers: { q: 'x'.repeat(1_000_001) } }] });
  assert.equal(huge.status, 413);
  const noUuid = await call('interviewer', 'POST', 'field/sync', { deviceId: 't1', pendingCount: 0, interviews: [{ uuid: 'x' }] });
  assert.equal(noUuid.status, 400);
  assert.equal((await call('interviewer', 'POST', 'field/sync', { deviceId: 't 1', pendingCount: 0, interviews: [] })).status, 400);
  assert.equal((await call('interviewer', 'GET', 'surveys/11111111-1111-4111-8111-111111111111/progress')).status, 403);
});

test('an interview must be finished, timed and consented to', () => {
  assert.equal(interviewProblem(item()), null);
  assert.match(interviewProblem(item({ status: 'partial' })), /finished/);
  assert.match(interviewProblem(item({ endedAt: '2026-12-01T09:00:00Z' })), /times/);
  assert.match(interviewProblem(item({ consent: { given: false, at: '2026-12-01T10:00:00Z' } })), /consent/);
  assert.match(interviewProblem(item({ version: 0 })), /version/);
  assert.match(interviewProblem(item({ answers: [] })), /answers/);
});

test('GPS is kept only with consent in both the survey and the interview', () => {
  const gps = { lat: 5.6, lng: -0.19, accuracy: 10 };
  assert.deepEqual(keptGps(definition, item({ gps })), gps);
  assert.equal(keptGps({ ...definition, consent: { text: 'x', gps: false } }, item({ gps })), null);
  assert.equal(keptGps(definition, item({ gps, consent: { given: true, at: '2026-12-01T10:00:00Z', gps: false } })), null);
  assert.equal(keptGps(definition, item({ gps: { lat: 95, lng: 0 } })), null);
  assert.deepEqual(keptGps(definition, item({ gps: { lat: 1, lng: 2, accuracy: -1, extra: 'x' } })), { lat: 1, lng: 2 });
});

test('the server decides the outcome from its own quota counts', () => {
  assert.deepEqual(judge(definition, item(), {}), { status: 'complete' });
  assert.deepEqual(judge(definition, item({ answers: { q1: 3 } }), {}), { status: 'screened_out' });
  assert.deepEqual(judge(definition, item({ answers: { q1: 1, q2: 5 } }), { Q1: 2 }), { status: 'over_quota' });
  assert.deepEqual(judge(definition, item({ answers: { q1: 1 } }), { Q1: 2 }), { status: 'over_quota' });
  // The tablet stopped at the quota before the server's count reached it: accepted as over quota, never counted.
  assert.deepEqual(judge(definition, item({ status: 'over_quota', answers: { q1: 1 } }), { Q1: 1 }), { status: 'over_quota' });
  assert.ok(judge(definition, item({ status: 'complete', answers: { q1: 1 } }), { Q1: 1 }).problems.length);
  assert.ok(judge(definition, item({ status: 'over_quota', answers: { q1: 2 } }), {}).problems.length);
  assert.ok(judge(definition, item({ answers: { q1: 9, q2: 1 } }), {}).problems.length);
});

test('a survey stops at its close or at the end of its closing date, whichever is first', () => {
  assert.equal(closedAt({ closed_at: null, closes: null }), null);
  assert.equal(closedAt({ closes: '2026-12-31' }).toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(closedAt({ closed_at: new Date('2026-12-05T08:00:00Z'), closes: '2026-12-31' }).toISOString(), '2026-12-05T08:00:00.000Z');
  assert.equal(closedAt({ closed_at: '2027-02-01T00:00:00Z', closes: '2026-12-31' }).toISOString(), '2027-01-01T00:00:00.000Z');
});
