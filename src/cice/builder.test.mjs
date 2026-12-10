import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addItem, addQuestion, changeOp, changeType, clausesOf, conditionFrom, conditionSources, lockedFacts, moveQuestion, newClause, newLoop,
  newQuestion, newQuota, newRule, nextBlockId, nextCode, nextQuestionId, nextRowId, placeProblems, removeItem, removeQuestion,
  sameDefinition, setItem, toggleLoopQuestion, updateQuestion,
} from './builder.mjs';
import { validate } from './logic.mjs';

const def = { schema: 1, questions: [{ id: 'q1', type: 'single', text: 'A', choices: [{ code: 1, label: 'x' }, { code: 4, label: 'y' }] }, { id: 'q3', type: 'text', text: 'B' }] };

test('new questions get a free id and the parts their type needs', () => {
  assert.equal(nextQuestionId(def), 'q4');
  assert.equal(nextQuestionId({ questions: [] }), 'q1');
  assert.deepEqual(newQuestion(def, 'multi').choices.map(c => c.code), [1, 2]);
  assert.deepEqual(newQuestion(def, 'grid').rows, [{ id: 'r1', label: '' }]);
  assert.equal(newQuestion(def, 'info').required, undefined);
  assert.equal(nextCode(def.questions[0].choices), 5);
  assert.equal(nextRowId([{ id: 'r2' }]), 'r3');
});

test('edits return a new definition and leave the old one alone', () => {
  const before = JSON.stringify(def);
  const { def: added, index } = addQuestion(def, 'nps', 0);
  assert.equal(index, 1);
  assert.deepEqual(added.questions.map(q => q.id), ['q1', 'q4', 'q3']);
  assert.deepEqual(addQuestion(def, 'nps').def.questions.map(q => q.id), ['q1', 'q3', 'q4']);
  assert.deepEqual(moveQuestion(def, 0, 1).questions.map(q => q.id), ['q3', 'q1']);
  assert.equal(moveQuestion(def, 0, -1), def);
  assert.deepEqual(removeQuestion(def, 0).questions.map(q => q.id), ['q3']);
  assert.equal(updateQuestion(def, 1, { text: 'C' }).questions[1].text, 'C');
  assert.equal(JSON.stringify(def), before);
});

test('changing type keeps what still fits', () => {
  const single = def.questions[0];
  assert.deepEqual(changeType(single, 'multi').choices, single.choices);
  assert.equal(changeType(single, 'text').choices, undefined);
  assert.deepEqual(changeType({ id: 'q9', type: 'scale', text: 't', scale: { min: 1, max: 7, labels: ['a', 'b'] } }, 'grid').scale.max, 7);
  assert.equal(changeType({ id: 'q9', type: 'scale', text: 't', scale: { min: 1, max: 7, labels: ['a', 'b'] } }, 'nps').scale, undefined);
  const carried = { id: 'q5', type: 'single', text: 't', carryForward: { from: 'q1', keep: 'selected' } };
  assert.deepEqual(changeType(carried, 'dropdown').carryForward, carried.carryForward);
  assert.equal(changeType({ id: 'q6', type: 'text', text: 't', required: false }, 'info').required, undefined);
});

test('locked facts say which ids, codes and rows a launched version fixes', () => {
  const facts = lockedFacts({ questions: [...def.questions, { id: 'g', type: 'grid', rows: [{ id: 'wait' }] }] });
  assert.equal(facts.has('q1'), true);
  assert.equal(facts.has('q9'), false);
  assert.equal(facts.codeLocked('q1', 4), true);
  assert.equal(facts.codeLocked('q1', 2), false);
  assert.equal(facts.rowLocked('g', 'wait'), true);
  assert.equal(lockedFacts(null).has('q1'), false);
});

test('problems are placed by question, consent or the rest', () => {
  const problems = validate({ schema: 1, questions: [{ id: 'q1', type: 'single', text: '', choices: [] }], consent: { text: '', gps: false },
    rules: [{ id: 'R1', kind: 'skip', after: 'q1', to: 'zz', when: { question: 'q1', op: 'answered' } }] });
  const placed = placeProblems(problems);
  assert.equal(placed.byQuestion.get(0).length, 2);
  assert.equal(placed.consent.length, 1);
  assert.match(placed.byItem.get('rules[0]')[0].message, /R1 jumps to zz/);
  assert.deepEqual(placed.other, []);
});

test('two definitions are the same whatever their key order', () => {
  assert.equal(sameDefinition({ a: 1, b: [{ c: 1, d: 2 }] }, { b: [{ d: 2, c: 1 }], a: 1 }), true);
  assert.equal(sameDefinition({ a: 1 }, { a: 2 }), false);
  assert.equal(sameDefinition(null, null), false);
});

// Invented survey for the logic editor.
const survey = {
  schema: 1, consent: { text: 'x', gps: false },
  questions: [
    { id: 'q1', type: 'single', text: 'Branch', required: true, choices: [{ code: 1, label: 'North' }, { code: 2, label: 'South' }] },
    { id: 'q2', type: 'multi', text: 'Tasks', required: true, choices: [{ code: 1, label: 'Deposit' }, { code: 2, label: 'Loan' }] },
    { id: 'q3', type: 'grid', text: 'Rate', required: true, rows: [{ id: 'wait', label: 'Wait' }] },
    { id: 'q4', type: 'info', text: 'Thanks' },
    { id: 'q5', type: 'nps', text: 'Recommend', required: true },
  ],
  rules: [{ id: 'R1', kind: 'display', target: 'q5', when: { question: 'q1', op: 'is', value: 1 } }], quotas: [], loops: [],
};
const errorsOf = def => validate(def).filter(p => p.severity === 'error');

test('new rules, quotas and loops take the next free id and start valid where they can', () => {
  assert.equal(nextBlockId(survey, 'R'), 'R2');
  assert.equal(nextBlockId({ quotas: [{ id: 'R1' }] }, 'R'), 'R2', 'ids are unique across rules, quotas and loops');
  for (const kind of ['display', 'skip', 'end']) {
    const def = addItem(survey, 'rules', newRule(survey, kind));
    assert.deepEqual(errorsOf(def), [], kind);
  }
  assert.deepEqual(newRule(survey, 'skip'), { id: 'R2', kind: 'skip', after: 'q1', to: 'q3', when: { question: 'q1', op: 'is', value: 1 } });
  const quota = { ...newQuota(survey), label: 'North', target: 40 };
  assert.deepEqual(errorsOf(addItem(survey, 'quotas', quota)), []);
  const loop = { ...newLoop(survey), label: 'Each task' };
  assert.deepEqual(loop, { id: 'L1', label: 'Each task', over: 'q2', questions: ['q3'] });
  assert.deepEqual(errorsOf(addItem(survey, 'loops', loop)), []);
  assert.deepEqual(toggleLoopQuestion(survey, { ...loop, questions: ['q5'] }, 'q3', true).questions, ['q3', 'q5'], 'kept in survey order');
});

test('conditions start from the question type and keep their value when the operator allows', () => {
  assert.deepEqual(newClause(survey, 'q2'), { question: 'q2', op: 'includes', value: 1 });
  assert.deepEqual(newClause(survey, 'q3'), { question: 'q3', row: 'wait', op: 'is', value: 1 });
  assert.deepEqual(newClause(survey, 'q5'), { question: 'q5', op: 'is', value: 0 });
  const clause = { question: 'q5', op: 'gte', value: 9 };
  assert.deepEqual(changeOp(survey, clause, 'lte'), { question: 'q5', op: 'lte', value: 9 });
  assert.deepEqual(changeOp(survey, clause, 'between'), { question: 'q5', op: 'between', value: [0, 10] });
  assert.deepEqual(changeOp(survey, clause, 'answered'), { question: 'q5', op: 'answered' });
  assert.deepEqual(conditionSources(survey, 2, null).map(q => q.id), ['q1', 'q2']);
  assert.deepEqual(conditionSources(survey, 2, 'q5').map(q => q.id), ['q1', 'q2', 'q5'], 'a chosen question still shows');
  assert.deepEqual(conditionSources(survey, null, null).map(q => q.id), ['q1', 'q2', 'q3', 'q5'], 'never an information question');
});

test('conditions read as one joined list, and groups inside groups are left alone', () => {
  const one = { question: 'q1', op: 'is', value: 1 };
  assert.deepEqual(clausesOf(one), { join: 'all', clauses: [one] });
  assert.deepEqual(clausesOf({ any: [one, one] }), { join: 'any', clauses: [one, one] });
  assert.deepEqual(clausesOf(undefined), { join: 'all', clauses: [] });
  assert.equal(clausesOf({ all: [one, { any: [one] }] }), null);
  assert.deepEqual(conditionFrom('any', [one]), one);
  assert.deepEqual(conditionFrom('any', [one, one]), { any: [one, one] });
});

test('logic list edits return a new definition', () => {
  const before = JSON.stringify(survey);
  const rule = { ...survey.rules[0], target: 'q3' };
  assert.equal(setItem(survey, 'rules', 0, rule).rules[0].target, 'q3');
  assert.deepEqual(removeItem(survey, 'rules', 0).rules, []);
  assert.equal(addItem({ schema: 1 }, 'loops', { id: 'L1' }).loops.length, 1);
  assert.equal(JSON.stringify(survey), before);
});
