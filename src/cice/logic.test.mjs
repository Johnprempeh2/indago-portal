import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswers, explainFlow, flow, quotaFor, render, validate } from './logic.mjs';

// The example from the contract (draft 3, section 4) without its loop block; `withLoop` below adds one. Invented data only.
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
  assert.deepEqual(at(problems, 'loops[0].label'), ['L1 needs a label.']);
  assert.deepEqual(at(problems, 'loops[0].questions'), ['L1 needs at least one question to repeat.']);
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
  assert.deepEqual(at(problems, 'rules[6].id'), ['r7 needs an upper-case id such as R1, Q1 or L1.']);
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

test('checkAnswers with quota counts does not require questions after a full quota ends the interview', () => {
  const def = survey();
  def.questions.find(question => question.id === 'q6').required = true;
  assert.ok(messages(checkAnswers(def, { q1: 2 })).includes('q6 is required.'));
  assert.deepEqual(checkAnswers(def, { q1: 2 }, { Q1: 50 }), []);
  assert.deepEqual(checkAnswers(def, { q1: 2 }, { Q1: 49 }), checkAnswers(def, { q1: 2 }));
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

// The contract example with its loop: q8 and q9 are asked once for each thing done at q2, and q9 only after a low q8.
const withLoop = () => {
  const def = survey();
  def.questions.splice(6, 0,
    { id: 'q8', type: 'scale', text: 'How easy was the {{loop}} part of your visit to {{q1}}?', required: true,
      scale: { min: 1, max: 7, labels: ['Very hard', 'Very easy'] } },
    { id: 'q9', type: 'comment', text: 'What made {{loop}} hard?' });
  def.loops = [{ id: 'L1', label: 'Each thing you did', over: 'q2', questions: ['q8', 'q9'] }];
  def.rules.push({ id: 'R4', kind: 'display', target: 'q9', when: { question: 'q8', op: 'lte', value: 3 } });
  return def;
};

const before = { q1: 2, q2: [3, 1], q3: 4, q4: 1, q5: { r1: 4 }, q6: 9 };

test('the contract example with its loop is valid', () => {
  assert.deepEqual(validate(withLoop()), []);
});

test('validate catches broken loops and rules that cross a loop', () => {
  const def = withLoop();
  def.questions.push({ id: 'loop', type: 'text', text: 'Thanks for {{q8}} and {{loop}}' });
  def.loops.push(
    { id: 'L2', label: '', over: 'q1', questions: ['q3', 'q5'] },
    { id: 'L3', label: 'Again', over: 'q2', questions: ['q9', 'q99'], codes: [7] },
  );
  def.rules.push(
    { id: 'R5', kind: 'skip', after: 'q8', when: { question: 'q8', op: 'lte', value: 1 }, to: 'q7' },
    { id: 'R6', kind: 'skip', after: 'q6', when: { question: 'q6', op: 'lte', value: 3 }, to: 'q9' },
    { id: 'R7', kind: 'display', target: 'q7', when: { question: 'q8', op: 'answered' } },
  );
  def.quotas.push({ id: 'Q2', label: 'Easy', target: 5, when: { question: 'q8', op: 'gte', value: 6 }, onFull: 'continue' });
  const problems = validate(def);
  for (const [path, message] of [
    ['questions[9].id', '"loop" is kept for {{loop}}, so no question can use it as its id.'],
    ['loops[1].label', 'L2 needs a label.'],
    ['loops[1].over', 'L2 can repeat only for each answer at a multi question, and q1 is single.'],
    ['loops[1].questions', 'L2 must repeat questions that sit together, with no other question between them.'],
    ['loops[2].questions[0]', 'q9 is in more than one loop, or listed twice.'],
    ['loops[2].questions[1]', 'L3 repeats q99, which is not in the survey.'],
    ['loops[2].codes', 'L3 can be limited only to codes that q2 has.'],
    ['rules[4].to', 'R5 jumps from q8 out of L1. A skip inside a loop must stay in it.'],
    ['rules[5].to', 'R6 jumps into the middle of L1. Jump to its first question, q8, or past its last.'],
    ['rules[6].when', 'R7 uses q8, which is repeated in L1, so only rules inside L1 can use it.'],
    ['quotas[1].when', 'Q2 uses q8, which is repeated in L1, so only rules inside L1 can use it.'],
  ]) assert.ok(at(problems, path).includes(message), `missing at ${path}: ${message}`);
  const text = at(problems, 'questions[9].text');
  assert.ok(text.includes('loop writes in {{q8}}, which is repeated in L1, so only questions in L1 can use it.'));
  assert.ok(text.includes('loop writes in {{loop}}, but it is not in a "repeat for each" block.'));
});

test('validate refuses a loop inside a loop', () => {
  const def = withLoop();
  def.questions.splice(8, 0, { id: 'q10', type: 'multi', text: 'Which staff?', choices: [{ code: 1, label: 'Teller' }] },
    { id: 'q11', type: 'text', text: 'About {{loop}}' });
  def.loops[0].questions.push('q10');
  def.loops.push({ id: 'L2', label: 'Each staff', over: 'q10', questions: ['q11'] });
  assert.deepEqual(at(validate(def), 'loops[1].over'), ['L2 repeats for q10, which is itself repeated in L1. Loops cannot sit inside loops.']);
});

test('validate against the locked version keeps loops and their questions', () => {
  const locked = withLoop();
  const moved = withLoop();
  moved.loops = [];
  assert.deepEqual(messages(validate(moved, { locked })), [
    'q8 writes in {{loop}}, but it is not in a "repeat for each" block.',
    'q9 writes in {{loop}}, but it is not in a "repeat for each" block.',
    'L1 is in a launched version, so it cannot be removed.',
    'q8 was launched inside L1, so it must stay in L1.',
    'q9 was launched inside L1, so it must stay in L1.',
  ]);
  const changed = withLoop();
  changed.questions.splice(6, 0, { id: 'q12', type: 'multi', text: 'Other things?', choices: [{ code: 1, label: 'Card' }] });
  changed.loops[0].over = 'q12';
  assert.deepEqual(messages(validate(changed, { locked })),
    ['L1 was launched repeating for each answer at q2, so it must still repeat for q2.']);
});

test('flow repeats the loop once per picked code, in choice order', () => {
  const def = withLoop();
  assert.deepEqual(flow(def, before), {
    next: 'q8', iteration: 1, visible: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q8'], status: 'in_progress', endedBy: null,
  });
  // Deposit was easy, so q9 is hidden for it and the loop moves on to Loan.
  assert.equal(flow(def, { ...before, L1: { 1: { q8: 6 } } }).iteration, 3);
  assert.deepEqual(flow(def, { ...before, L1: { 1: { q8: 6 }, 3: { q8: 2 } } }), {
    next: 'q9', iteration: 3, visible: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q8', 'q9'], status: 'in_progress', endedBy: null,
  });
  const leaving = flow(def, { ...before, L1: { 1: { q8: 6 }, 3: { q8: 2 } } }, undefined, { from: 'q9', iteration: 3 });
  assert.deepEqual([leaving.next, leaving.iteration], ['q7', null]);
  assert.throws(() => flow(def, before, undefined, { from: 'q8' }), /q8 is repeated in L1, so say which iteration/);
  // Nothing picked at q2: the loop is not asked.
  assert.equal(flow(def, { q1: 1, q3: 4 }, undefined, { from: 'q6' }).next, 'q7');
  // `codes` limits the loop to some answers.
  def.loops[0].codes = [3];
  assert.deepEqual([flow(def, before).next, flow(def, before).iteration], ['q8', 3]);
});

test('render writes the iteration label and that iteration\'s answers', () => {
  const def = withLoop();
  assert.equal(render(def, 'q8', before, 3).text, 'How easy was the Loan part of your visit to Osu?');
  assert.equal(render(def, 'q9', { ...before, L1: { 3: { q8: 2 } } }, 3).text, 'What made Loan hard?');
  assert.equal(render(def, 'q8', before).text, 'How easy was the  part of your visit to Osu?');
});

test('checkAnswers checks each iteration and where loop answers sit', () => {
  const def = withLoop();
  assert.deepEqual(checkAnswers(def, { ...before, L1: { 1: { q8: 6 }, 3: { q8: 2, q9: 'Slow' } } }), []);
  const problems = checkAnswers(def, { ...before, q8: 5, L1: { 1: { q8: 9, q9: 'x' }, 2: { q8: 1 }, 3: {} } });
  assert.deepEqual(problems.map(item => [item.path, item.message]), [
    ['answers.q8', 'q8 is repeated in L1, so its answers go under L1.'],
    ['answers.L1.1.q9', 'q9 (Deposit) has an answer but was not asked.'],
    ['answers.L1.2', 'L1 has answers for code 2, but it was not repeated for that code.'],
    ['answers.L1.1.q8', 'q8 (Deposit): the answer must be a whole number from 1 to 7.'],
    ['answers.L1.3.q8', 'q8 (Loan) is required.'],
  ]);
  assert.ok(messages(checkAnswers(def, { ...before, L1: 'x' })).includes('L1: the answers must be grouped by the code they repeat for.'));
});

test('explainFlow gives one entry per iteration', () => {
  const def = withLoop();
  const why = explainFlow(def, { ...before, L1: { 1: { q8: 6 }, 3: { q8: 2, q9: 'Slow' } } }, undefined, { from: 'q7' });
  assert.deepEqual(why.slice(6), [
    { questionId: 'q8', iteration: 1, shown: true, kind: 'pipe', text: 'Piped from q1: Osu' },
    { questionId: 'q9', iteration: 1, shown: false, kind: 'display', ruleId: 'R4', text: 'Hidden by R4: shown only when q8 is at most 3' },
    { questionId: 'q8', iteration: 3, shown: true, kind: 'pipe', text: 'Piped from q1: Osu' },
    { questionId: 'q9', iteration: 3, shown: true, kind: 'display', ruleId: 'R4', text: 'Shown by R4: q8 is at most 3' },
    { questionId: 'q7', shown: true, text: 'Shown' },
  ]);
  def.questions[6].text = 'How easy was the {{loop}} part?';
  assert.deepEqual(explainFlow(def, before)[6], { questionId: 'q8', iteration: 1, shown: true, kind: 'loop', text: 'Repeated for Deposit (L1)' });
  // Not reached yet: the later iterations are listed, each with its code.
  assert.deepEqual(explainFlow(def, before).slice(7).map(entry => [entry.questionId, entry.iteration, entry.text]), [
    ['q9', 1, 'Not reached yet'], ['q8', 3, 'Not reached yet'], ['q9', 3, 'Not reached yet'], ['q7', undefined, 'Not reached yet'],
  ]);
  assert.deepEqual(explainFlow(def, { q1: 1, q3: 4 }, undefined, { from: 'q6' })[6], {
    questionId: 'q8', shown: false, kind: 'loop', text: 'Not asked: L1 repeats for each answer at q2, and there were none',
  });
});

test('operatorsFor offers the operators validate accepts for each kind of question', async () => {
  const { operatorsFor } = await import('./logic.mjs');
  assert.deepEqual(operatorsFor({ type: 'multi' }), ['answered', 'not_answered', 'includes', 'excludes', 'count_gte']);
  assert.deepEqual(operatorsFor({ type: 'grid' }), ['answered', 'not_answered']);
  assert.ok(operatorsFor({ type: 'grid' }, 'wait').includes('between'));
  assert.ok(operatorsFor({ type: 'dropdown' }).includes('any_of'));
  assert.deepEqual(operatorsFor(undefined), []);
});
