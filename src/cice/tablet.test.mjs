import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withAnswer, nextStep } from './testmode.mjs';
import {
  BATCH_INTERVIEWS, applySync, batchesOf, beginInterview, deviceIdOf, finishCurrent, loadDevice, localCounts, memoryStorage,
  pendingOf, rejectedOf, rememberMe, rememberedMe, retryRejected, saveDevice, syncAll, syncState, updateCurrent,
} from './tablet.mjs';
import { interviewProblem, judge } from '../../netlify/functions/cice/field.mjs';

// Invented survey: a screener that ends at q1 = 3, a quota on q1 = 1 that ends interviews when full.
const definition = {
  schema: 1,
  consent: { text: 'Invented consent.', gps: true },
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch?', required: true, choices: [{ code: 1, label: 'North' }, { code: 2, label: 'South' }, { code: 3, label: 'Staff' }] },
    { id: 'q2', type: 'nps', text: 'Recommend?', required: true },
  ],
  rules: [{ id: 'R1', kind: 'end', after: 'q1', status: 'screened_out', when: { question: 'q1', op: 'is', value: 3 } }],
  quotas: [{ id: 'Q1', label: 'North', target: 2, onFull: 'end', when: { question: 'q1', op: 'is', value: 1 } }],
  loops: [],
};
const assignment = {
  surveyId: '22222222-2222-4222-8222-222222222222', name: 'Invented survey', closes: null, target: 10,
  version: 3, hash: 'h3', definition, quotaCounts: { Q1: 1 },
};

// Answers the current interview question by question and returns the device once it has ended.
function interview(device, answers, options) {
  let next = beginInterview(device, assignment, options);
  for (const value of answers) {
    const { test } = next.current;
    const moved = nextStep(definition, { ...test, answers: withAnswer(definition, test.answers, test.current, value) }, next.current.counts);
    next = updateCurrent(next, moved);
    if (moved.ended) break;
  }
  return finishCurrent(next);
}

test('the device id is made once and fits the server pattern', () => {
  const storage = memoryStorage();
  const id = deviceIdOf(storage);
  assert.match(id, /^[A-Za-z0-9_.:-]{1,100}$/);
  assert.equal(deviceIdOf(storage), id);
  assert.equal(loadDevice(storage, 'm1').deviceId, id);
});

test('only an interviewer is remembered for offline opening', () => {
  const storage = memoryStorage();
  rememberMe(storage, { memberId: 'm1', name: 'A', email: 'a@example.test', memberships: [{ role: 'interviewer', clientId: null }] });
  assert.deepEqual(rememberedMe(storage), { memberId: 'm1', name: 'A', memberships: [{ role: 'interviewer', clientId: null }] });
  rememberMe(storage, { memberId: 'm2', name: 'B', memberships: [{ role: 'researcher', clientId: null }] });
  assert.equal(rememberedMe(storage), null);
});

test('a finished interview is queued with what the server checks, and the server accepts it', () => {
  const device = interview(loadDevice(memoryStorage(), 'm1'), [2, 9], { gps: true, location: { lat: 5.6, lng: -0.2, accuracy: 12 } });
  assert.equal(device.current, null);
  const [item] = pendingOf(device);
  assert.equal(item.status, 'complete');
  assert.deepEqual(item.answers, { q1: 2, q2: 9 });
  assert.deepEqual(item.consent.gps, true);
  const [[sent]] = batchesOf(device);
  assert.deepEqual(Object.keys(sent).sort(), ['answers', 'consent', 'endedAt', 'gps', 'startedAt', 'status', 'surveyId', 'uuid', 'version']);
  assert.equal(interviewProblem(sent), null);
  assert.deepEqual(judge(definition, sent, assignment.quotaCounts), { status: 'complete' });
});

test('screen-outs and full quotas end the interview as the server would judge it', () => {
  const screened = interview(loadDevice(memoryStorage(), 'm1'), [3]);
  assert.equal(pendingOf(screened)[0].status, 'screened_out');
  // Q1 is at 1 of 2 on the server; this tablet's own unsent complete fills it, so the next North respondent is over quota.
  let device = interview(loadDevice(memoryStorage(), 'm1'), [1, 10]);
  assert.deepEqual(pendingOf(device)[0].quotas, ['Q1']);
  assert.deepEqual(localCounts(assignment, device), { Q1: 2 });
  device = interview(device, [1, 10]);
  const over = pendingOf(device)[1];
  assert.equal(over.status, 'over_quota');
  assert.deepEqual(over.quotas, []);
  assert.deepEqual(judge(definition, batchesOf(device)[0][1], { Q1: 2 }), { status: 'over_quota' });
});

test('batches hold at most 50 interviews, oldest first', () => {
  const interviews = Array.from({ length: 120 }, (_, i) => ({
    uuid: crypto.randomUUID(), surveyId: assignment.surveyId, version: 3, status: 'complete', state: 'pending',
    startedAt: '2026-12-01T10:00:00Z', endedAt: `2026-12-01T10:${String(59 - (i % 60)).padStart(2, '0')}:00Z`,
    consent: { given: true, at: '2026-12-01T10:00:00Z' }, answers: { q1: 2, q2: 9 },
  }));
  const batches = batchesOf({ interviews });
  assert.deepEqual(batches.map(b => b.length), [BATCH_INTERVIEWS, BATCH_INTERVIEWS, 20]);
  const ends = batches.flat().map(b => b.endedAt);
  assert.deepEqual(ends, [...ends].sort());
});

test('a big batch is split to stay under the server body limit', () => {
  const long = 'x'.repeat(5000);
  const interviews = Array.from({ length: 40 }, () => ({
    uuid: crypto.randomUUID(), state: 'pending', endedAt: '2026-12-01T10:00:00Z', answers: { q1: long, q2: long, q3: long, q4: long, q5: long },
  }));
  const batches = batchesOf({ interviews });
  assert.ok(batches.length > 1);
  for (const batch of batches) assert.ok(new TextEncoder().encode(JSON.stringify(batch)).length < 1_000_000);
});

test('accepted and duplicate interviews leave the device; rejected ones stay with the reason', () => {
  let device = loadDevice(memoryStorage(), 'm1');
  device = { ...device, assignments: [assignment] };
  device = interview(interview(interview(device, [2, 9]), [2, 8]), [2, 7]);
  const [a, b, c] = pendingOf(device);
  device = applySync(device, {
    results: [{ uuid: a.uuid, status: 'accepted', outcome: 'complete' }, { uuid: b.uuid, status: 'duplicate' },
      { uuid: c.uuid, status: 'rejected', reason: 'closed', message: 'The survey had closed.' }],
    quotaCounts: { [assignment.surveyId]: { Q1: 2 } },
  }, new Date('2026-12-01T12:00:00Z'));
  assert.equal(device.synced, 2);
  assert.equal(pendingOf(device).length, 0);
  assert.deepEqual(rejectedOf(device).map(item => [item.uuid, item.reason, item.message]), [[c.uuid, 'closed', 'The survey had closed.']]);
  assert.deepEqual(device.assignments[0].quotaCounts, { Q1: 2 });
  assert.equal(device.lastSyncAt, '2026-12-01T12:00:00.000Z');
  assert.equal(batchesOf(device).length, 0, 'a rejected interview is not sent again by itself');
  assert.equal(batchesOf(retryRejected(device, c.uuid))[0][0].uuid, c.uuid);
});

test('an interview finished while a sync runs is kept, and each batch is saved as it comes back', async () => {
  const storage = memoryStorage();
  let device = interview(loadDevice(storage, 'm1'), [2, 9]);
  const sent = pendingOf(device)[0];
  const api = {
    sync: async body => {
      // The interviewer finishes another interview while this sync is on the wire.
      device = interview(device, [2, 6]);
      return { results: body.interviews.map(item => ({ uuid: item.uuid, status: 'accepted' })), quotaCounts: {} };
    },
  };
  await syncAll(api, () => device, next => { device = next; saveDevice(storage, 'm1', next); });
  assert.equal(pendingOf(device).length, 1);
  assert.notEqual(pendingOf(device)[0].uuid, sent.uuid);
  assert.equal(pendingOf(loadDevice(storage, 'm1')).length, 1);
});

test('a failed sync keeps every interview on the device', async () => {
  let device = interview(loadDevice(memoryStorage(), 'm1'), [2, 9]);
  const api = { sync: async () => { throw Object.assign(new Error('The survey service could not be reached.'), { code: 'offline' }); } };
  await assert.rejects(syncAll(api, () => device, next => { device = next; }));
  assert.equal(pendingOf(device).length, 1);
  assert.match(syncState(device, { online: true, syncing: false, error: { code: 'offline' } }).text, /Offline\. 1 waiting/);
  assert.match(syncState(device, { online: true, syncing: false, error: { code: 'sign_in' } }).text, /Sign in again/);
});
