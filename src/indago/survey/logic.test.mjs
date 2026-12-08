import test from 'node:test';
import assert from 'node:assert/strict';
import { END, OVER_QUOTA, checkAnswers, choicesFor, explainFlow, isShown, nextQuestion, pathFor, pruneAnswers, quotaMatches, scaleFor, textFor, validateDefinition } from './logic.mjs';

// The example from the agreed API shape (GRE-7883). Invented data only.
const survey = () => ({
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch did you visit?', required: true,
      choices: [{ code: 1, label: 'Accra Central' }, { code: 2, label: 'Osu' }, { code: 3, label: 'Old branch', hidden: true }] },
    { id: 'q2', type: 'multi', text: 'What did you do there?',
      choices: [{ code: 1, label: 'Deposit' }, { code: 2, label: 'Complaint' }, { code: 3, label: 'Loan' }] },
    { id: 'q3', type: 'csat', text: 'How satisfied were you with {{q1}}?', choices: 'standard' },
    { id: 'q4', type: 'single', text: 'Which of these mattered most?', choicesFrom: { question: 'q2', mode: 'selected' } },
    { id: 'q5', type: 'grid', text: 'How would you rate each of these?',
      rows: [{ id: 'r1', label: 'Speed' }, { id: 'r2', label: 'Staff' }],
      scale: { min: 1, max: 5, labels: ['Very poor', 'Very good'] } },
    { id: 'q6', type: 'scale', text: 'How easy was it to find the branch?', scale: { min: 1, max: 7, labels: ['Very hard', 'Very easy'] } },
    { id: 'q7', type: 'nps', text: 'How likely are you to recommend this bank?' },
  ],
  consent: { text: 'This survey is for Indago Research. Your answers are confidential.', gps: true },
  rules: [
    { id: 'R1', kind: 'display', target: 'q4', when: { question: 'q2', op: 'count_gte', value: 2 } },
    { id: 'R2', kind: 'skip', after: 'q3', when: { question: 'q3', op: 'any_of', value: [5, 6] }, to: 'end' },
  ],
  quotas: [{ id: 'Q1', label: 'Osu branch', target: 50, when: { question: 'q1', op: 'is', value: 2 } }],
});

test('the contract example is a valid definition', () => {
  assert.deepEqual(validateDefinition(survey()), []);
});

test('validateDefinition never throws and explains what is wrong', () => {
  assert.deepEqual(validateDefinition(null), ['The survey definition is missing.']);
  assert.ok(validateDefinition({ questions: 'x' }).includes('Add at least one question.'));
  assert.ok(validateDefinition({ questions: [null], consent: { text: 'Hi', gps: false } }).includes('Question 1 is empty.'));
  assert.ok(validateDefinition({ questions: [{ id: 'q1', type: 'text', text: 'Hi' }] }).includes('Add the consent text people see before they start.'));
});

test('validateDefinition catches broken questions', () => {
  const def = survey();
  def.questions.push(
    { id: 'q1', type: 'text', text: 'Again' },
    { id: '9x', type: 'text', text: 'Bad id' },
    { id: 'q8', type: 'single', text: 'Codes', choices: [{ code: 1, label: 'A' }, { code: 1, label: 'B' }] },
    { id: 'q9', type: 'grid', text: 'No rows', scale: 'standard' },
    { id: 'q10', type: 'scale', text: 'Wide', scale: { min: 0, max: 11, labels: ['Low', 'High'] } },
    { id: 'q11', type: 'scale', text: 'Upside down', scale: { min: 5, max: 1, labels: ['Low', 'High'] } },
    { id: 'q12', type: 'nps', text: 'Custom NPS', scale: { min: 1, max: 5, labels: ['Low', 'High'] } },
    { id: 'q13', type: 'info', text: 'Thanks', required: true },
    { id: 'q14', type: 'text', text: 'About {{q15}}' },
    { id: 'q15', type: 'single', text: 'From text', choicesFrom: { question: 'q14', mode: 'selected' } },
    { id: 'q16', type: 'carousel', text: 'Unknown' },
  );
  const errors = validateDefinition(def);
  for (const expected of [
    'q1 is used by more than one question.',
    '9x needs an id that starts with a letter and has only letters, numbers and _ (64 at most).',
    'q8 uses code 1 for more than one choice.',
    'q9 needs at least one row.',
    'q10 has more than 11 points on its scale.',
    'q11 needs a scale whose min and max are whole numbers, with min below max.',
    'q12 is NPS, which is always 0 to 10, so it takes no scale.',
    'q13 is information only, so it cannot be required.',
    'q14 writes in {{q15}}, which is not asked before it.',
    'q15 can carry choices only from a single, multi or dropdown question.',
    'q16 has an unknown type "carousel".',
  ]) assert.ok(errors.includes(expected), `missing: ${expected}\n${errors.join('\n')}`);
});

test('validateDefinition catches broken rules and quotas', () => {
  const def = survey();
  def.rules.push(
    { id: 'R3', kind: 'skip', after: 'q5', when: { question: 'q5', row: 'r1', op: 'lte', value: 2 }, to: 'q2' },
    { id: 'R4', kind: 'display', target: 'q2', when: { question: 'q6', op: 'gte', value: 3 } },
    { id: 'R5', kind: 'display', target: 'q6', when: { question: 'qx', op: 'answered' } },
    { id: 'R6', kind: 'display', target: 'q6', when: { question: 'q2', op: 'is', value: 1 } },
    { id: 'R7', kind: 'display', target: 'q6', when: { question: 'q1', op: 'is', value: 9 } },
    { id: 'R8', kind: 'display', target: 'q6', when: { question: 'q5', row: 'r9', op: 'gte', value: 3 } },
    { id: 'R1', kind: 'display', target: 'q6', when: { question: 'q1', op: 'answered' } },
    { id: 'R9', kind: 'branch', after: 'q1', branches: [] },
  );
  def.quotas.push({ id: 'Q2', label: '', target: 0, when: { all: [] } });
  const errors = validateDefinition(def);
  for (const expected of [
    'R3 jumps back from q5 to q2. Rules can only jump forward.',
    'R4 uses q6, which is not asked before it.',
    'R5 uses qx, which is not in the survey.',
    'R6 cannot use "is" on q2.',
    'R7 has a value that q1 cannot have.',
    'R8 uses row r9, which q5 does not have.',
    'R1 is used by more than one rule or quota.',
    'R9 needs at least one branch.',
    'Q2 needs a label.',
    'Q2 needs a target of 1 or more.',
    'Q2 has an empty "all" or "any" group.',
  ]) assert.ok(errors.includes(expected), `missing: ${expected}\n${errors.join('\n')}`);
});

test('display rules, carry forward and skip to end decide the path', () => {
  const def = survey();
  assert.equal(nextQuestion(def, {}), 'q1');
  assert.equal(nextQuestion(def, { q1: 2, q2: [1] }, 'q3'), 'q5', 'q4 is hidden with one answer at q2');
  assert.equal(isShown(def, 'q4', { q2: [1] }), false);
  assert.equal(nextQuestion(def, { q1: 2, q2: [1, 2], q3: 3 }, 'q3'), 'q4');
  assert.deepEqual(choicesFor(def, def.questions[3], { q2: [1, 2] }), [{ code: 1, label: 'Deposit' }, { code: 2, label: 'Complaint' }]);
  assert.equal(nextQuestion(def, { q1: 2, q2: [1, 2], q3: 5 }, 'q3'), END, 'R2 ends the interview');
  assert.equal(nextQuestion(def, { q1: 2, q2: [1], q7: 9 }, 'q7'), END);
  assert.throws(() => nextQuestion(def, {}, 'nope'), /not a question/);
});

test('branch rules take the first path that matches', () => {
  const def = survey();
  def.rules = [{ id: 'B1', kind: 'branch', after: 'q1', branches: [
    { when: { question: 'q1', op: 'is', value: 1 }, to: 'q6' },
    { when: { question: 'q1', op: 'any_of', value: [1, 2] }, to: 'q7' },
  ] }];
  assert.deepEqual(validateDefinition(def), []);
  assert.equal(nextQuestion(def, { q1: 1 }, 'q1'), 'q6');
  assert.equal(nextQuestion(def, { q1: 2 }, 'q1'), 'q7');
});

test('carry forward writes in labels and hides hidden choices', () => {
  const def = survey();
  assert.equal(textFor(def, def.questions[2], { q1: 2 }), 'How satisfied were you with Osu?');
  assert.equal(textFor(def, def.questions[2], {}), 'How satisfied were you with ?');
  assert.deepEqual(choicesFor(def, def.questions[0]).map(choice => choice.code), [1, 2]);
  def.questions[3].choicesFrom.mode = 'not_selected';
  assert.deepEqual(choicesFor(def, def.questions[3], { q2: [1, 2] }), [{ code: 3, label: 'Loan' }]);
  assert.deepEqual(scaleFor(def.questions[2]), { min: 1, max: 5, labels: ['Very dissatisfied', 'Very satisfied'] });
  assert.deepEqual(scaleFor(def.questions[6]), { min: 0, max: 10, labels: ['Not at all likely', 'Extremely likely'] });
});

test('answers left behind after going back no longer steer the flow', () => {
  const def = survey();
  // The interviewer picked two activities, answered q4, then went back and kept only one.
  const answers = { q1: 1, q2: [1], q3: 4, q4: 2, q5: { r1: 4, r2: 5 }, q6: 7, q7: 10 };
  assert.deepEqual(pathFor(def, answers).path, ['q1', 'q2', 'q3', 'q5', 'q6', 'q7']);
  assert.equal(Object.hasOwn(pruneAnswers(def, answers), 'q4'), false);
  assert.deepEqual(checkAnswers(def, answers), ['q4 has an answer but was not asked.']);
  assert.deepEqual(checkAnswers(def, pruneAnswers(def, answers)), []);
});

test('checkAnswers rejects answers that do not fit the question', () => {
  const def = survey();
  def.questions[4].required = true;
  assert.deepEqual(checkAnswers(def, 'x'), ['The answers are missing.']);
  assert.deepEqual(checkAnswers(def, { q2: [1] }), ['q1 is required.', 'q5 is required.']);
  const errors = checkAnswers(def, { q1: 3, q2: [1, 1], q3: 6, qz: 'x' });
  assert.deepEqual(errors, [
    'qz is not a question in this survey.',
    'q1: the answer is not one of its choices.',
    'q2: the answers must be a list of its choices, each once.',
    'q3: the answer must be a whole number from 1 to 5.',
  ]);
  assert.deepEqual(checkAnswers(def, { q1: 1, q5: { r1: 2 }, q7: 11 }), ['q5: answer every row.', 'q7: the answer must be a whole number from 0 to 10.']);
  assert.deepEqual(checkAnswers(def, { q1: 1, q5: { r1: 2, r3: 1 } }), ['q5: r3 is not a row of this grid.']);
  assert.deepEqual(checkAnswers(def, { q1: 1, q2: [1, 2], q3: 4, q4: 3, q5: { r1: 1, r2: 1 } }), ['q4: the answer is not one of its choices.']);
});

test('quotas count matching interviews and stop a new one once full', () => {
  const def = survey();
  assert.deepEqual(quotaMatches(def, { q1: 2 }), ['Q1']);
  assert.deepEqual(quotaMatches(def, { q1: 1 }), []);
  assert.equal(nextQuestion(def, { q1: 2 }, 'q1', { quotaCounts: { Q1: 49 } }), 'q2');
  assert.equal(nextQuestion(def, { q1: 2 }, 'q1', { quotaCounts: { Q1: 50 } }), OVER_QUOTA);
  assert.equal(nextQuestion(def, { q1: 1 }, 'q1', { quotaCounts: { Q1: 50 } }), 'q2');
});

test('explainFlow says why each question is shown or not, matching the path', () => {
  const def = survey();
  const answers = { q1: 2, q2: [1], q3: 5 };
  const flow = explainFlow(def, answers);
  assert.deepEqual(flow.map(entry => entry.shown), def.questions.map(question => pathFor(def, answers).path.includes(question.id)));
  assert.deepEqual(flow[0], { questionId: 'q1', shown: true });
  assert.deepEqual(flow[2], { questionId: 'q3', shown: true, kind: 'pipe', text: 'Piped from q1: Osu' });
  assert.deepEqual(flow[3], { questionId: 'q4', shown: false, kind: 'skip', ruleId: 'R2', text: 'Skipped by R2 after q3' });

  const shown = explainFlow(def, { q1: 2, q2: [1, 2], q3: 3 });
  assert.deepEqual(shown[3], { questionId: 'q4', shown: true, kind: 'display', ruleId: 'R1', text: 'Shown by R1: q2 has at least 2 answers' });
  const hidden = explainFlow(def, { q1: 2, q2: [1], q3: 3 });
  assert.deepEqual(hidden[3], { questionId: 'q4', shown: false, kind: 'display', ruleId: 'R1', text: 'Hidden by R1: shown only when q2 has at least 2 answers' });

  const full = explainFlow(def, { q1: 2 }, { Q1: 50 });
  assert.deepEqual(full[1], { questionId: 'q2', shown: false, kind: 'quota', ruleId: 'Q1', text: 'Over quota Q1 (50 of 50)' });
});
