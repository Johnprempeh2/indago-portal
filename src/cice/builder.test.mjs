import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addQuestion, changeType, lockedFacts, moveQuestion, newQuestion, nextCode, nextQuestionId, nextRowId,
  placeProblems, removeQuestion, sameDefinition, updateQuestion,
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
  assert.match(placed.other[0].message, /R1 jumps to zz/);
});

test('two definitions are the same whatever their key order', () => {
  assert.equal(sameDefinition({ a: 1, b: [{ c: 1, d: 2 }] }, { b: [{ d: 2, c: 1 }], a: 1 }), true);
  assert.equal(sameDefinition({ a: 1 }, { a: 2 }), false);
  assert.equal(sameDefinition(null, null), false);
});
