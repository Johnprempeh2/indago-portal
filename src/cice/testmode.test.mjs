import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswers, validate } from './logic.mjs';
import { answerIssue, answerOf, answerText, backStep, explainTest, iterationName, nextStep, scalePoints, startTest, withAnswer } from './testmode.mjs';

// Invented survey: a screener with an end rule, a multi that a loop repeats over, a quota on q1, a display rule.
const def = {
  schema: 1,
  consent: { text: 'Invented consent.', gps: false },
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch?', required: true, choices: [{ code: 1, label: 'North' }, { code: 2, label: 'South' }, { code: 3, label: 'Staff' }] },
    { id: 'q2', type: 'multi', text: 'What did you do?', required: true, choices: [{ code: 1, label: 'Deposit' }, { code: 2, label: 'Loan' }, { code: 3, label: 'Card' }] },
    { id: 'q3', type: 'scale', text: 'How was the {{loop}}?', required: true },
    { id: 'q4', type: 'nps', text: 'Recommend?', required: true },
    { id: 'q5', type: 'comment', text: 'Why {{q4}}?', required: false },
  ],
  rules: [
    { id: 'R1', kind: 'end', after: 'q1', status: 'screened_out', when: { question: 'q1', op: 'is', value: 3 } },
    { id: 'R2', kind: 'display', target: 'q5', when: { question: 'q4', op: 'lte', value: 6 } },
  ],
  quotas: [{ id: 'Q1', label: 'North', target: 10, onFull: 'end', when: { question: 'q1', op: 'is', value: 1 } }],
  loops: [{ id: 'L1', label: 'Each task', over: 'q2', questions: ['q3'] }],
};

const answer = (t, value) => ({ ...t, answers: withAnswer(def, t.answers, t.current, value) });

test('the invented survey is valid', () => {
  assert.deepEqual(validate(def).filter(p => p.severity === 'error'), []);
});

test('a full run repeats the loop for each pick, follows the display rule and passes the server check', () => {
  let t = startTest(def, {});
  assert.deepEqual(t.current, { questionId: 'q1', iteration: null });
  t = nextStep(def, answer(t, 2), {});
  t = nextStep(def, answer(t, [3, 1]), {});
  assert.deepEqual(t.current, { questionId: 'q3', iteration: 1 }, 'iterations follow choice order');
  assert.equal(iterationName(def, t.current), 'Deposit');
  t = nextStep(def, answer(t, 4), {});
  assert.deepEqual(t.current, { questionId: 'q3', iteration: 3 });
  t = nextStep(def, answer(t, 2), {});
  t = nextStep(def, answer(t, 9), {});
  assert.equal(t.ended.status, 'complete', 'q5 stays hidden for a 9');
  assert.deepEqual(t.answers, { q1: 2, q2: [3, 1], L1: { 1: { q3: 4 }, 3: { q3: 2 } }, q4: 9 });
  assert.deepEqual(checkAnswers(def, t.answers, {}), []);
  const why = explainTest(def, t, {});
  assert.equal(why.find(e => e.questionId === 'q5').text, 'Hidden by R2: shown only when q4 is at most 6');
  assert.equal(answerOf(def, t.answers, { questionId: 'q3', iteration: 3 }), 2);
  assert.equal(answerText(def, def.questions[1], [3, 1]), 'Card, Deposit');
});

test('going back removes the answer you leave, so a changed pick drops its loop answers', () => {
  let t = startTest(def, {});
  t = nextStep(def, answer(t, 2), {});
  t = nextStep(def, answer(t, [1, 2]), {});
  t = nextStep(def, answer(t, 5), {});
  assert.deepEqual(t.current, { questionId: 'q3', iteration: 2 });
  t = backStep(def, t);
  assert.deepEqual(t.current, { questionId: 'q3', iteration: 1 });
  t = backStep(def, t);
  assert.deepEqual(t.current, { questionId: 'q2', iteration: null });
  assert.deepEqual(t.answers, { q1: 2, q2: [1, 2] }, 'the loop group is gone, not left empty');
  assert.equal(backStep(def, backStep(def, t)).current.questionId, 'q1');
});

test('an end rule and a full quota stop the test, and the panel says why', () => {
  let t = nextStep(def, answer(startTest(def, {}), 3), {});
  assert.equal(t.ended.status, 'screened_out');
  assert.equal(explainTest(def, t, {}).find(e => e.questionId === 'q2').text, 'Ended by R1 after q1 (screened out)');
  t = nextStep(def, answer(startTest(def, { Q1: 10 }), 1), { Q1: 10 });
  assert.equal(t.ended.status, 'over_quota');
  assert.equal(t.ended.endedBy, 'Q1');
  assert.equal(explainTest(def, t, { Q1: 10 }).at(-1).text, 'Over quota Q1 (10 of 10)');
  assert.equal(backStep(def, t).current.questionId, 'q1', 'back from the end returns to the last question');
  assert.equal(backStep(def, t).answers.q1, 1, 'and keeps its answer');
});

test('answer checks before moving on', () => {
  assert.equal(answerIssue(def.questions[0], undefined), 'This question needs an answer.');
  assert.equal(answerIssue(def.questions[4], ''), null);
  assert.equal(answerIssue({ type: 'grid', required: true, rows: [{ id: 'a' }, { id: 'b' }] }, { a: 1 }), 'Answer every row.');
  assert.equal(answerIssue({ type: 'numeric', min: 1, max: 9 }, 12), 'Enter 9 or less.');
  assert.equal(answerIssue({ type: 'info' }, undefined), null);
  assert.deepEqual(scalePoints(def.questions[3]), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(scalePoints({ type: 'scale', scale: { min: 1, max: 7, labels: ['a', 'b'] } }).length, 7);
  assert.deepEqual(scalePoints({ type: 'text' }), []);
});
