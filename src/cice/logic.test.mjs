import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswers, explainFlow, flow, quotaFor, render, validate } from './logic.mjs';

// The example from the contract (draft 3, section 4) without its loop block, which comes in PR 1b. Invented data only.
const survey = () => ({
  schema: 1,
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch did you visit?', required: true,
      choices: [{ code: 1, label: 'Accra Central' }, { code: 2, label: 'Osu' }, { code: 3, label: 'Old branch', hidden: true }] },
    { id: 'q2', type: 'multi', text: 'What did you do there?',
      choices: [{ code: 1, label: 'Deposit' }, { code: 2, label: 'Complaint' }, { code: 3, label: 'Loan' }] },
    { id: 'q3', type: 'csat', text: 'How satisfied were you with {{q1}}?', scale: 'standard' },
    { id: 'q4', type: 'single', text: 'Which of these mattered most?', choices: [], carryForward: { from: 'q2', keep: 'selected' } },
    { id: 'q5', type: 'grid', text: 'How would you rate each of these?',
      rows: [{ id: 'r1', label: 'Speed' }, { id: 'r2', label: 'Staff' }],
      scale: { min: 1, max: 5, labels: ['Very poor', 'Very good'] } },
    { id: 'q6', type: 'nps', text: 'How likely are you to recommend this bank?' },
    { id: 'q7', type: 'info', text: 'Thank you.' },
  ],
  consent: { text: 'This survey is for Indago Research. Your answers are confidential.', gps: true },
  rules: [
    { id: 'R1', kind: 'display', target: 'q4', when: { question: 'q2', op: 'count_gte', value: 2 } },
    { id: 'R2', kind: 'skip', after: 'q3', when: { question: 'q3', op: 'lte', value: 2 }, to: 'q6' },
    { id: 'R3', kind: 'end', after: 'q1', when: { question: 'q1', op: 'not_answered' }, status: 'screened_out' },
  ],
  quotas: [{ id: 'Q1', label: 'Osu branch', target: 50, when: { question: 'q1', op: 'is', value: 2 }, onFull: 'end' }],
});

const messages = problems => problems.map(item => item.message);
const at = (problems, path) => problems.filter(item => item.path === path).map(item => item.message);

test('the contract example is a valid definition', () => {
  assert.deepEqual(validate(survey()), []);
});

test('validate never throws and says where each problem is', () => {
  assert.deepEqual(validate(null), [{ severity: 'error', path: '', message: 'The survey definition is missing.' }]);
  const problems = validate({ questions: 'x', loops: [{ id: 'L1' }] });
  assert.deepEqual(at(problems, 'schema'), ['The survey definition must say "schema": 1.']);
  assert.deepEqual(at(problems, 'questions'), ['Add at least one question.']);
  assert.deepEqual(at(problems, 'consent.text'), ['Add the consent text people see before they start.']);
  assert.deepEqual(at(problems, 'loops'), ['"Repeat for each" blocks are not ready yet. Remove them for now.']);
  assert.ok(problems.every(item => item.severity === 'error'));
});

test('validate catches broken questions', () => {
  const def = survey();
  def.questions.push(
    { id: 'q1', type: 'text', text: 'Again' },
    { id: 'Q9', type: 'text', text: 'Upper-case id' },
    { id: 'q10', type: 'single', text: 'Codes', choices: [{ code: 1, label: 'A' }, { code: 1, label: 'B' }] },
    { id: 'q11', type: 'grid', text: 'No rows', scale: 'standard' },
    { id: 'q12', type: 'scale', text: 'Wide', scale: { min: 0, max: 11, labels: ['Low', 'High'] } },
    { id: 'q13', type: 'loyalty', text: 'Upside down', scale: { min: 5, max: 1, labels: ['Low', 'High'] } },
    { id: 'q14', type: 'nps', text: 'Custom NPS', scale: { min: 1, max: 5, labels: ['Low', 'High'] } },
    { id: 'q15', type: 'info', text: 'Thanks', required: true },
    { id: 'q16', type: 'text', text: 'About {{q17}}' },
    { id: 'q17', type: 'single', text: 'From text', choices: [{ code: 1, label: 'A' }], carryForward: { from: 'q16', keep: 'some' } },
    { id: 'q18', type: 'carousel', text: 'Unknown' },
  );
  const found = messages(validate(def));
  for (const expected of [
    'q1 is used by more than one question.',
    'Q9 needs an id of up to 24 lower-case letters, numbers or _, starting with a letter.',
    'q10 uses code 1 for more than one choice.',
    'q11 needs at least one row.',
    'q12 has more than 11 points on its scale.',
    'q13 needs a scale whose min and max are whole numbers, with min below max.',
    'q14 is NPS, which is always 0 to 10, so it takes no scale.',
    'q15 is information only, so it cannot be required.',
    'q16 writes in {{q17}}, which is not asked before it.',
    'q17 can carry choices forward only from a single or multi question.',
    'q17 must keep the "selected" or "not_selected" choices.',
    'q17 carries its choices forward, so its own choice list must be empty.',
    'q18 has an unknown type "carousel".',
  ]) assert.ok(found.includes(expected), `missing: ${expected}`);
});

test('validate catches broken rules and quotas, and warns about a skip that does nothing', () => {
  const def = survey();
  def.rules.push(
    { id: 'R4', kind: 'skip', after: 'q5', when: { question: 'q5', row: 'r1', op: 'lte', value: 2 }, to: 'q2' },
    { id: 'R5', kind: 'end', after: 'q2', when: { question: 'q2', op: 'is', value: 1 }, status: 'over_quota' },
    { id: 'R6', kind: 'display', target: 'q2', when: { question: 'q3', op: 'gte', value: 4 } },
    { id: 'r7', kind: 'branch', after: 'q1' },
    { id: 'R8', kind: 'skip', after: 'q1', when: { question: 'q1', op: 'is', value: 9 }, to: 'q2' },
    { id: 'R1', kind: 'display', target: 'q6', when: { question: 'q5', op: 'gte', value: 3 } },
  );
  def.quotas.push({ id: 'Q2', label: '', target: 0, when: { question: 'q7', op: 'answered' } });
  const problems = validate(def);
  assert.deepEqual(at(problems, 'rules[3].to'), ['R4 jumps back from q5 to q2. Rules can only jump forward.']);
  assert.ok(at(problems, 'rules[4].status').includes('R5 must end the interview as "complete" or "screened_out".'));
  assert.ok(at(problems, 'rules[4].when').includes('R5 cannot use "is" on q2.'));
  assert.deepEqual(at(problems, 'rules[5].when'), ['R6 uses q3, which is not asked before it.']);
  assert.deepEqual(at(problems, 'rules[6].id'), ['r7 needs an upper-case id such as R1 or Q1.']);
  assert.deepEqual(at(problems, 'rules[6].kind'), ['r7 must be a display, skip or end rule.']);
  assert.deepEqual(problems.filter(item => item.path === 'rules[7].to'), [
    { severity: 'warning', path: 'rules[7].to', message: 'R8 jumps to q2, the very next question, so it changes nothing.' },
  ]);
  assert.ok(at(problems, 'rules[7].when').includes('R8 has a value that q1 cannot have.'));
  assert.deepEqual(at(problems, 'rules[8].when'), ['R1 cannot use "gte" on q5.']);
  assert.deepEqual(at(problems, 'rules[8].id'), ['R1 is used by more than one rule, quota or loop.']);
  for (const [path, message] of [
    ['quotas[1].label', 'Q2 needs a label.'],
    ['quotas[1].target', 'Q2 needs a target of 1 or more.'],
    ['quotas[1].onFull', 'Q2 must say what happens when it is full: "end" or "continue".'],
    ['quotas[1].when', 'Q2 uses q7, which is information only and has no answer.'],
  ]) assert.deepEqual(at(problems, path), [message]);
});

test('validate against the locked version keeps ids, types, codes and rows', () => {
  const locked = survey();
  const def = survey();
  def.questions = def.questions.filter(question => question.id !== 'q6');
  def.questions[1] = { ...def.questions[1], choices: def.questions[1].choices.filter(choice => choice.code !== 3) };
  def.questions[0].choices[1] = { code: 2, label: 'Osu Oxford Street' };
  def.questions[2] = { ...def.questions[2], type: 'ces' };
  def.questions[4] = { ...def.questions[4], rows: [{ id: 'r1', label: 'Speed' }] };
  def.questions.push({ id: 'q8', type: 'text', text: 'New in this wave' });
  def.questions[0].choices.push({ code: 4, label: 'Tema' });
  def.rules = def.rules.filter(rule => rule.id !== 'R2');
  const problems = validate(def, { locked });
  assert.deepEqual(messages(problems.filter(item => item.severity === 'error')), [
    'q2 code 3 (Loan) is in a launched version, so it cannot be removed. Hide it instead.',
    'q3 was launched as csat, so its type cannot change. Add a new question instead.',
    'q5 row r2 (Staff) is in a launched version, so it cannot be removed.',
    'q6 is in a launched version, so it cannot be removed. Hide it with a display rule instead.',
  ]);
  assert.deepEqual(problems.filter(item => item.severity === 'warning'), [{
    severity: 'warning', path: 'questions[0].choices[1]',
    message: 'q1 code 2 was "Osu" and is now "Osu Oxford Street". Make sure it still means the same answer, or the waves will not compare.',
  }]);
});

test('flow walks the survey, skipping and carrying forward', () => {
  const def = survey();
  assert.deepEqual(flow(def, {}), { next: 'q1', iteration: null, visible: ['q1'], status: 'in_progress', endedBy: null });
  // One thing done: q4 has fewer than two choices to carry, so R1 hides it.
  assert.equal(flow(def, { q1: 1, q2: [1], q3: 4 }).next, 'q5');
  assert.equal(flow(def, { q1: 1, q2: [1, 3], q3: 4 }).next, 'q4');
  // Low satisfaction: R2 skips the follow-ups.
  assert.deepEqual(flow(def, { q1: 1, q2: [1], q3: 2 }).visible, ['q1', 'q2', 'q3', 'q6']);
  // The info question needs `from` to move past it; then the interview is complete.
  const answers = { q1: 1, q2: [2], q3: 5, q5: { r1: 4, r2: 5 }, q6: 9 };
  assert.equal(flow(def, answers).next, 'q7');
  assert.deepEqual(flow(def, answers, undefined, { from: 'q7' }), {
    next: null, iteration: null, visible: ['q1', 'q2', 'q3', 'q5', 'q6', 'q7'], status: 'complete', endedBy: null,
  });
  // An optional question left blank is passed once the screen leaves it.
  assert.equal(flow(def, { q1: 1 }, undefined, { from: 'q2' }).next, 'q3');
});

test('flow ends the interview with an end rule or a full quota', () => {
  const def = survey();
  assert.deepEqual(flow(def, {}, undefined, { from: 'q1' }), {
    next: null, iteration: null, visible: ['q1'], status: 'screened_out', endedBy: 'R3',
  });
  assert.equal(flow(def, { q1: 2 }, { Q1: 49 }).next, 'q2');
  assert.deepEqual(flow(def, { q1: 2 }, { Q1: 50 }), { next: null, iteration: null, visible: ['q1'], status: 'over_quota', endedBy: 'Q1' });
  assert.equal(flow(def, { q1: 1 }, { Q1: 50 }).next, 'q2');
  // A quota that continues when full never stops an interview.
  def.quotas[0].onFull = 'continue';
  assert.equal(flow(def, { q1: 2 }, { Q1: 50 }).next, 'q2');
});

test('only answers on the path steer the flow', () => {
  const def = survey();
  // q3 was 2 (skip to q6) and q5 was answered before going back; q3 is now 1, so R2 still holds and q5 stays skipped.
  const stale = { q1: 1, q2: [1], q3: 1, q5: { r1: 3 }, q6: 7 };
  assert.deepEqual(flow(def, stale, undefined, { done: true }).visible, ['q1', 'q2', 'q3', 'q6', 'q7']);
  assert.deepEqual(messages(checkAnswers(def, stale)), ['q5 has an answer but was not asked.']);
});

test('render fills pipes and carries choices forward, hidden choices included only by code', () => {
  const def = survey();
  assert.deepEqual(render(def, 'q3', { q1: 2 }), {
    text: 'How satisfied were you with Osu?', choices: [], scale: { min: 1, max: 5, labels: ['Very dissatisfied', 'Very satisfied'] },
  });
  assert.equal(render(def, 'q3', {}).text, 'How satisfied were you with ?');
  assert.deepEqual(render(def, 'q1').choices, [{ code: 1, label: 'Accra Central' }, { code: 2, label: 'Osu' }]);
  assert.deepEqual(render(def, 'q4', { q2: [1, 3] }).choices, [{ code: 1, label: 'Deposit' }, { code: 3, label: 'Loan' }]);
  def.questions[3].carryForward.keep = 'not_selected';
  assert.deepEqual(render(def, 'q4', { q2: [1, 3] }).choices, [{ code: 2, label: 'Complaint' }]);
  assert.deepEqual(render(def, 'q6').scale, { min: 0, max: 10, labels: ['Not at all likely', 'Extremely likely'] });
  assert.throws(() => render(def, 'q99'), /q99 is not a question/);
});

test('checkAnswers refuses unasked, unknown, out-of-range and missing answers', () => {
  const def = survey();
  assert.deepEqual(checkAnswers(def, { q1: 1, q2: [1, 3], q3: 4, q4: 3, q5: { r1: 2 }, q6: 10 }), []);
  assert.deepEqual(checkAnswers(def, 'nope'), [{ severity: 'error', path: 'answers', message: 'The answers are missing.' }]);
  const problems = checkAnswers(def, { q1: 1, q2: [1, 9], q3: 6, q4: 2, q5: { r9: 1 }, q6: 11, q7: 'x', q99: 1 });
  assert.deepEqual(messages(problems), [
    'q99 is not a question in this survey.',
    'q2: the answers must be a list of its choices, each once.',
    'q3: the answer must be a whole number from 1 to 5.',
    'q4: the answer is not one of its choices.',
    'q5: r9 is not a row of this grid.',
    'q6: the answer must be a whole number from 0 to 10.',
    'q7: this is information only, so it takes no answer.',
  ]);
  // q1 is required, but leaving it blank ends the interview by R3, so nothing after it was asked.
  assert.deepEqual(messages(checkAnswers(def, {})), ['q1 is required.']);
  assert.equal(problems[0].path, 'answers.q99');
});

test('quotaFor counts only answers on the path', () => {
  const def = survey();
  def.quotas.push({ id: 'Q2', label: 'Unhappy', target: 10, when: { question: 'q5', row: 'r2', op: 'lte', value: 2 }, onFull: 'continue' });
  assert.deepEqual(quotaFor(def, { q1: 2, q3: 5, q5: { r2: 1 } }), ['Q1', 'Q2']);
  assert.deepEqual(quotaFor(def, { q1: 2, q3: 1, q5: { r2: 1 } }), ['Q1']);
});

test('explainFlow gives the reason for every question, from the same walk as flow', () => {
  const def = survey();
  const why = explainFlow(def, { q1: 2, q2: [1], q3: 2, q6: 3 });
  assert.deepEqual(why, [
    { questionId: 'q1', shown: true, text: 'Shown' },
    { questionId: 'q2', shown: true, text: 'Shown' },
    { questionId: 'q3', shown: true, kind: 'pipe', text: 'Piped from q1: Osu' },
    { questionId: 'q4', shown: false, kind: 'skip', ruleId: 'R2', text: 'Skipped by R2 after q3' },
    { questionId: 'q5', shown: false, kind: 'skip', ruleId: 'R2', text: 'Skipped by R2 after q3' },
    { questionId: 'q6', shown: true, text: 'Shown' },
    { questionId: 'q7', shown: true, text: 'Shown' },
  ]);
  assert.deepEqual(explainFlow(def, { q1: 2, q2: [1], q3: 4 })[3],
    { questionId: 'q4', shown: false, kind: 'display', ruleId: 'R1', text: 'Hidden by R1: shown only when q2 has at least 2 answers' });
  assert.deepEqual(explainFlow(def, { q1: 2, q2: [1, 2], q3: 4 })[3],
    { questionId: 'q4', shown: true, kind: 'display', ruleId: 'R1', text: 'Shown by R1: q2 has at least 2 answers' });
  assert.deepEqual(explainFlow(def, { q1: 2 }, { Q1: 50 })[1],
    { questionId: 'q2', shown: false, kind: 'quota', ruleId: 'Q1', text: 'Over quota Q1 (50 of 50)' });
  assert.deepEqual(explainFlow(def, {}, undefined, { from: 'q1' })[1],
    { questionId: 'q2', shown: false, kind: 'end', ruleId: 'R3', text: 'Ended by R3 after q1 (screened out)' });
  assert.deepEqual(explainFlow(def, { q1: 1 })[2], { questionId: 'q3', shown: false, text: 'Not reached yet' });
  const flowed = flow(def, { q1: 2, q2: [1], q3: 2, q6: 3 }, undefined, { from: 'q7' }).visible;
  assert.deepEqual(why.filter(entry => entry.shown).map(entry => entry.questionId), flowed);
});
