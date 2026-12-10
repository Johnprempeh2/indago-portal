// The CICE survey definition and its logic engine. The builder's test mode, the field tablet, the web link and the
// server all run this file, so every screen and the stored data agree on which questions an interview asks.
// Contract: document "API shape: CICE survey platform" (draft 3) on GRE-7883, sections 4 and 5.
// A loop block ("repeat for each") asks its questions once per code picked at an earlier multi question. Its answers
// sit under the loop id, keyed by that code: { "L1": { "1": { "q7": 6 } } }. Each pass is an "iteration".

export const SCHEMA = 1;
export const QUESTION_TYPES = ['single', 'multi', 'dropdown', 'grid', 'scale', 'nps', 'csat', 'ces', 'loyalty', 'numeric', 'text', 'comment', 'info'];
export const STATUSES = ['in_progress', 'complete', 'screened_out', 'over_quota'];

const CHOICE_TYPES = new Set(['single', 'multi', 'dropdown']);
const SCALE_TYPES = new Set(['scale', 'csat', 'ces', 'loyalty', 'grid']);
const NUMBER_TYPES = new Set(['scale', 'nps', 'csat', 'ces', 'loyalty', 'numeric']);
const STANDARD_SCALES = {
  scale: { min: 1, max: 5, labels: ['Very poor', 'Very good'] },
  grid: { min: 1, max: 5, labels: ['Very poor', 'Very good'] },
  csat: { min: 1, max: 5, labels: ['Very dissatisfied', 'Very satisfied'] },
  ces: { min: 1, max: 5, labels: ['Very difficult', 'Very easy'] },
  loyalty: { min: 1, max: 5, labels: ['Very unlikely', 'Very likely'] },
};
const NPS_SCALE = { min: 0, max: 10, labels: ['Not at all likely', 'Extremely likely'] };
const MAX_SCALE_POINTS = 11;
const TEXT_LIMITS = { text: 500, comment: 5000 };
// Question ids become SPSS variable names, with room for loop and grid suffixes.
const QUESTION_ID = /^[a-z][a-z0-9_]{0,23}$/;
const ROW_ID = /^[a-z0-9_]{1,16}$/i;
// Rule, quota and loop ids are upper-case so they never clash with question ids.
const BLOCK_ID = /^[A-Z][A-Z0-9_]{0,23}$/;
const PIPE = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;
// `{{loop}}` writes the current iteration's label, so no question may use "loop" as its id.
const LOOP_PIPE = 'loop';
const END_STATUSES = ['complete', 'screened_out'];
const OPS = {
  choice: ['answered', 'not_answered', 'is', 'is_not', 'any_of', 'none_of'],
  multi: ['answered', 'not_answered', 'includes', 'excludes', 'count_gte'],
  number: ['answered', 'not_answered', 'is', 'is_not', 'any_of', 'none_of', 'gte', 'lte', 'between'],
  text: ['answered', 'not_answered'],
};

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const listOf = (def, key) => (Array.isArray(def?.[key]) ? def[key].filter(isObject) : []);
const questionsOf = def => listOf(def, 'questions');
const byId = (def, id) => questionsOf(def).find(q => q.id === id);
const indexOf = (def, id) => questionsOf(def).findIndex(q => q.id === id);
const nonEmpty = value => typeof value === 'string' && value.trim() !== '';
const isAnswered = value => value !== undefined && value !== null && value !== ''
  && !(Array.isArray(value) && !value.length) && !(isObject(value) && !Object.keys(value).length);
const has = (answers, id) => isObject(answers) && Object.hasOwn(answers, id) && isAnswered(answers[id]);

export function scaleFor(question) {
  if (question?.type === 'nps') return NPS_SCALE;
  if (!SCALE_TYPES.has(question?.type)) return null;
  return question.scale === undefined || question.scale === 'standard' ? STANDARD_SCALES[question.type] : question.scale;
}

// Every choice a question can have, hidden ones included, following carry forward back to its source.
function allChoices(def, question, depth = 0) {
  if (!CHOICE_TYPES.has(question?.type) || depth > 50) return [];
  if (isObject(question.carryForward)) {
    const source = byId(def, question.carryForward.from);
    return source && indexOf(def, source.id) < indexOf(def, question.id) ? allChoices(def, source, depth + 1) : [];
  }
  return Array.isArray(question.choices) ? question.choices.filter(isObject) : [];
}

function choicesFor(def, question, answers) {
  if (!CHOICE_TYPES.has(question?.type)) return [];
  if (isObject(question.carryForward)) {
    const source = byId(def, question.carryForward.from);
    if (!source || indexOf(def, source.id) >= indexOf(def, question.id)) return [];
    const picked = new Set([answers[source.id]].flat());
    const keep = question.carryForward.keep !== 'not_selected';
    return choicesFor(def, source, answers).filter(choice => picked.has(choice.code) === keep);
  }
  return allChoices(def, question).filter(choice => !choice.hidden).map(({ code, label }) => ({ code, label }));
}

const labelOf = (def, question, code) => allChoices(def, question).find(choice => choice.code === code)?.label ?? String(code);

function answerText(def, question, value) {
  if (!question || !isAnswered(value) || question.type === 'grid') return '';
  return CHOICE_TYPES.has(question.type) ? [value].flat().map(code => labelOf(def, question, code)).join(', ') : String(value);
}

const pipeText = (def, text, answers, loopLabel = '') => String(text ?? '')
  .replace(PIPE, (_, id) => (id === LOOP_PIPE ? loopLabel : answerText(def, byId(def, id), answers[id])));

// Which loop, if any, each question is listed in, as the definition says (first listing wins). `validate` uses this.
function membership(def) {
  const member = new Map();
  for (const loop of listOf(def, 'loops')) {
    for (const id of Array.isArray(loop.questions) ? loop.questions : []) if (!member.has(id)) member.set(id, loop.id);
  }
  return member;
}

// The loops the engine can run, keyed by each repeated question's id, with the block's first and last index. A loop
// that `validate` refuses (not over an earlier multi, questions not together, nested) is left out, so its questions
// are asked once, as if the loop were not there.
function loopsOf(def) {
  const blocks = [];
  const taken = new Set();
  for (const loop of listOf(def, 'loops')) {
    const over = byId(def, loop.over);
    const indexes = (Array.isArray(loop.questions) ? loop.questions : []).map(id => indexOf(def, id));
    if (over?.type !== 'multi' || !indexes.length || indexes.includes(-1) || new Set(indexes).size !== indexes.length) continue;
    const start = Math.min(...indexes);
    const end = Math.max(...indexes);
    const ids = questionsOf(def).slice(start, end + 1).map(question => question.id);
    if (end - start + 1 !== indexes.length || start <= indexOf(def, over.id) || ids.some(id => taken.has(id))) continue;
    ids.forEach(id => taken.add(id));
    blocks.push({ id: loop.id, label: loop.label, over: over.id, codes: loop.codes, start, end, ids });
  }
  const loops = new Map();
  for (const block of blocks) if (!taken.has(block.over)) block.ids.forEach(id => loops.set(id, block));
  return loops;
}

// The codes a loop repeats for, in the order of its source question's choices.
function iterationCodes(def, block, answers) {
  const picked = new Set([answers[block.over]].flat());
  const limit = Array.isArray(block.codes) ? block.codes : null;
  return allChoices(def, byId(def, block.over)).map(choice => choice.code)
    .filter(code => picked.has(code) && (!limit || limit.includes(code)));
}

const iterationLabel = (def, block, code) => labelOf(def, byId(def, block.over), code);

// One iteration's answers, or {} when there are none.
function groupOf(answers, block, code) {
  const group = isObject(answers) && isObject(answers[block.id]) ? answers[block.id] : {};
  return isObject(group[String(code)]) ? group[String(code)] : {};
}

function evaluate(cond, answers) {
  if (!isObject(cond)) return false;
  if (Array.isArray(cond.all)) return cond.all.every(item => evaluate(item, answers));
  if (Array.isArray(cond.any)) return cond.any.some(item => evaluate(item, answers));
  let value = answers[cond.question];
  if (cond.row !== undefined) value = isObject(value) ? value[cond.row] : undefined;
  if (cond.op === 'not_answered') return !isAnswered(value);
  if (!isAnswered(value)) return false;
  const given = [value].flat();
  const wanted = [cond.value].flat();
  switch (cond.op) {
    case 'answered': return true;
    case 'is': return value === cond.value;
    case 'is_not': return value !== cond.value;
    case 'any_of': return wanted.includes(value);
    case 'none_of': return !wanted.includes(value);
    case 'includes': return given.includes(cond.value);
    case 'excludes': return !given.includes(cond.value);
    case 'count_gte': return given.length >= cond.value;
    case 'gte': return value >= cond.value;
    case 'lte': return value <= cond.value;
    case 'between': return value >= wanted[0] && value <= wanted[1];
    default: return false;
  }
}

function conditionQuestions(cond) {
  if (!isObject(cond)) return [];
  if (Array.isArray(cond.all)) return cond.all.flatMap(conditionQuestions);
  if (Array.isArray(cond.any)) return cond.any.flatMap(conditionQuestions);
  return [cond.question];
}

function describe(def, cond) {
  if (Array.isArray(cond?.all)) return cond.all.map(item => describe(def, item)).join(' and ');
  if (Array.isArray(cond?.any)) return cond.any.map(item => describe(def, item)).join(' or ');
  const question = byId(def, cond?.question);
  const row = cond?.row !== undefined ? question?.rows?.find(item => item?.id === cond.row) : null;
  const subject = row ? `${cond.question} ${row.label}` : cond?.question;
  const name = code => (CHOICE_TYPES.has(question?.type) ? labelOf(def, question, code) : String(code));
  const [low, high] = [cond?.value].flat();
  switch (cond?.op) {
    case 'answered': return `${subject} is answered`;
    case 'not_answered': return `${subject} is not answered`;
    case 'is': return `${subject} is ${name(cond.value)}`;
    case 'is_not': return `${subject} is not ${name(cond.value)}`;
    case 'any_of': return `${subject} is one of ${[cond.value].flat().map(name).join(', ')}`;
    case 'none_of': return `${subject} is none of ${[cond.value].flat().map(name).join(', ')}`;
    case 'includes': return `${subject} includes ${name(cond.value)}`;
    case 'excludes': return `${subject} does not include ${name(cond.value)}`;
    case 'count_gte': return `${subject} has at least ${cond.value} answers`;
    case 'gte': return `${subject} is at least ${cond.value}`;
    case 'lte': return `${subject} is at most ${cond.value}`;
    case 'between': return `${subject} is between ${low} and ${high}`;
    default: return `${subject} meets an unknown condition`;
  }
}

// Why a question is not shown, given the answers before it, or null when it is shown.
function hiddenBy(def, question, answers) {
  for (const rule of listOf(def, 'rules')) {
    if (rule.kind === 'display' && rule.target === question.id && !evaluate(rule.when, answers)) {
      return { kind: 'display', ruleId: rule.id, text: `Hidden by ${rule.id}: shown only when ${describe(def, rule.when)}` };
    }
  }
  if (isObject(question.carryForward) && !choicesFor(def, question, answers).length) {
    return { kind: 'pipe', text: `Hidden: no choices to carry forward from ${question.carryForward.from}` };
  }
  return null;
}

// The first skip or end rule after `questionId` that holds, in list order.
const ruleAfter = (def, questionId, answers) => listOf(def, 'rules')
  .find(rule => rule.after === questionId && ['skip', 'end'].includes(rule.kind) && evaluate(rule.when, answers));

// A full quota with onFull "end" stops the interview once every question its condition uses has been passed.
function fullQuota(def, answers, quotaCounts, index) {
  if (!isObject(quotaCounts)) return null;
  for (const quota of listOf(def, 'quotas')) {
    if (quota.onFull !== 'end') continue;
    const count = Number(quotaCounts[quota.id] ?? 0);
    if (count < quota.target) continue;
    const known = conditionQuestions(quota.when).every(id => indexOf(def, id) !== -1 && indexOf(def, id) <= index);
    if (known && evaluate(quota.when, answers)) return { quota, count };
  }
  return null;
}

// Where a step sits on the path, as [block start, iteration rank, index], compared in that order. A loop's
// iterations run one after another, each through all of the block, so this orders steps the way they are asked.
// Null for a loop question with a code its loop cannot repeat for.
function keyOf(def, block, index, code) {
  if (!block) return [index, 0, 0];
  const rank = allChoices(def, byId(def, block.over)).findIndex(choice => choice.code === code);
  return rank === -1 ? null : [block.start, rank, index];
}

const compare = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
const END_KEY = [Infinity, 0, 0];

// How far the interview has gone. `done`: all of it (the server, on a finished interview). `from` (and `iteration`,
// for a loop question): the step the screen is leaving. Otherwise the furthest step that has an answer.
function passedKey(def, loops, answers, { from, iteration, done } = {}) {
  if (done) return END_KEY;
  if (from !== undefined && from !== null) {
    const index = indexOf(def, from);
    if (index === -1) throw new Error(`${from} is not a question in this survey.`);
    const block = loops.get(from);
    const key = keyOf(def, block, index, iteration);
    if (!key) throw new Error(`${from} is repeated in ${block.id}, so say which iteration the screen is leaving.`);
    return key;
  }
  let furthest = [-1, 0, 0];
  const reach = key => { if (key && compare(key, furthest) > 0) furthest = key; };
  questionsOf(def).forEach((question, index) => {
    const block = loops.get(question.id);
    if (!block) {
      if (has(answers, question.id)) reach(keyOf(def, null, index));
      return;
    }
    const group = isObject(answers[block.id]) ? answers[block.id] : {};
    for (const [code, values] of Object.entries(group)) if (has(values, question.id)) reach(keyOf(def, block, index, Number(code)));
  });
  return furthest;
}

// Walks the survey from the start. Only answers to steps on the path count, so an answer left behind after the
// interviewer went back and changed an earlier one can never steer the flow. Skip and end rules after a question act
// only once the interview has passed that step. Inside an iteration, conditions and pipes read that iteration's
// answers for the loop's questions and the top-level answers for the rest.
// Returns `steps` (every step reached, shown or not, in order), `rest` (the steps after the interview stopped),
// `seen` (the answers on the path, loop answers under the loop id) and how it stopped.
function walk(def, answers, quotaCounts, options) {
  const questions = questionsOf(def);
  const loops = loopsOf(def);
  const passed = passedKey(def, loops, answers, options);
  const seen = {};
  const steps = [];
  const iterations = new Map();
  const viewOf = (block, code) => (block ? { ...seen, ...seen[block.id][String(code)] } : seen);
  let stop = null;

  // One question at one step. Returns the index to go to next within the same pass, or null when the interview stops.
  const visit = (index, block, code) => {
    const question = questions[index];
    const iteration = block ? code : null;
    const view = viewOf(block, code);
    const hidden = hiddenBy(def, question, view);
    if (hidden) {
      steps.push({ question, iteration, block, shown: false, reason: hidden });
      return index + 1;
    }
    steps.push({ question, iteration, block, shown: true, view });
    const at = { index, block, iteration };
    if (compare(keyOf(def, block, index, code), passed) > 0) {
      stop = { ...at, status: 'in_progress', next: question.id };
      return null;
    }
    const given = block ? groupOf(answers, block, code) : answers;
    const kept = block ? seen[block.id][String(code)] : seen;
    if (has(given, question.id)) kept[question.id] = given[question.id];
    const full = fullQuota(def, seen, quotaCounts, index);
    if (full) {
      stop = { ...at, status: 'over_quota', endedBy: full.quota.id, ...full };
      return null;
    }
    const rule = ruleAfter(def, question.id, viewOf(block, code));
    if (rule?.kind === 'end') {
      stop = { ...at, status: rule.status, endedBy: rule.id, rule };
      return null;
    }
    const to = rule ? indexOf(def, rule.to) : -1;
    if (to <= index) return index + 1;
    for (let skipped = index + 1; skipped < to; skipped += 1) {
      const id = questions[skipped].id;
      const inside = Boolean(block) && block.ids.includes(id);
      steps.push({ question: questions[skipped], iteration: inside ? code : null, block: inside ? block : null, shown: false,
        reason: { kind: 'skip', ruleId: rule.id, text: `Skipped by ${rule.id} after ${rule.after}` } });
    }
    return to;
  };

  let index = 0;
  while (index < questions.length && !stop) {
    const block = loops.get(questions[index].id);
    if (!block) {
      index = visit(index, null, null) ?? index;
      continue;
    }
    const codes = iterationCodes(def, block, seen);
    iterations.set(block.id, codes);
    if (!codes.length) {
      const reason = { kind: 'loop', text: `Not asked: ${block.id} repeats for each answer at ${block.over}, and there were none` };
      for (let skipped = index; skipped <= block.end; skipped += 1) steps.push({ question: questions[skipped], iteration: null, block: null, shown: false, reason });
    } else {
      seen[block.id] = {};
      for (const code of codes) {
        seen[block.id][String(code)] = {};
        for (let inner = index; inner !== null && inner <= block.end;) inner = visit(inner, block, code);
        if (stop) break;
      }
    }
    index = block.end + 1;
  }
  if (!stop) stop = { index: questions.length, block: null, iteration: null, status: 'complete' };
  return { ...stop, steps, rest: restAfter(def, loops, stop, iterations, seen), seen, iterations };
}

// The steps after the one the interview stopped at, for the "why" panel: the rest of this iteration, the later
// iterations, then the rest of the survey (a loop not reached yet repeats for the codes picked so far, if any).
function restAfter(def, loops, stop, iterations, seen) {
  const questions = questionsOf(def);
  const rest = [];
  const pass = (block, code, from) => {
    for (let index = from; index <= block.end; index += 1) rest.push({ question: questions[index], iteration: code });
  };
  let index = stop.index + 1;
  if (stop.block) {
    const codes = iterations.get(stop.block.id);
    pass(stop.block, stop.iteration, index);
    codes.slice(codes.indexOf(stop.iteration) + 1).forEach(code => pass(stop.block, code, stop.block.start));
    index = stop.block.end + 1;
  }
  while (index < questions.length) {
    const block = loops.get(questions[index].id);
    if (!block) {
      rest.push({ question: questions[index], iteration: null });
      index += 1;
      continue;
    }
    const codes = iterationCodes(def, block, seen);
    if (codes.length) codes.forEach(code => pass(block, code, index));
    else pass(block, null, index);
    index = block.end + 1;
  }
  return rest;
}

// Where the interview is: the next step to show (`next`, and `iteration`, the loop code, for a loop question), the
// questions shown so far and the next (each id once), and how it ended. `options.from` (with `options.iteration` in
// a loop) is the step the screen is leaving, needed to move past an info or unanswered optional question;
// `options.done` marks a finished interview, as the server sees it.
export function flow(def, answers = {}, quotaCounts, options) {
  const run = walk(def, isObject(answers) ? answers : {}, quotaCounts, options);
  const visible = [...new Set(run.steps.filter(step => step.shown).map(step => step.question.id))];
  const going = run.status === 'in_progress';
  return { next: going ? run.next : null, iteration: going ? run.iteration : null, visible, status: run.status, endedBy: run.endedBy ?? null };
}

// A question as the respondent sees it: pipes filled in and carried-forward choices applied. For a loop question,
// `iteration` is the code being repeated for: its answers fill the pipes and `{{loop}}` writes its label.
export function render(def, questionId, answers = {}, iteration) {
  const question = byId(def, questionId);
  if (!question) throw new Error(`${questionId} is not a question in this survey.`);
  const safe = isObject(answers) ? answers : {};
  const block = loopsOf(def).get(questionId);
  const inside = Boolean(block) && iteration !== undefined && iteration !== null;
  const view = inside ? { ...safe, ...groupOf(safe, block, iteration) } : safe;
  const loopLabel = inside ? iterationLabel(def, block, iteration) : '';
  return { text: pipeText(def, question.text, view, loopLabel), choices: choicesFor(def, question, view), scale: scaleFor(question) };
}

// The quotas a finished interview counts towards.
export function quotaFor(def, answers = {}) {
  const { seen } = walk(def, isObject(answers) ? answers : {}, null, { done: true });
  return listOf(def, 'quotas').filter(quota => evaluate(quota.when, seen)).map(quota => quota.id);
}

// Every choice a question can have, hidden and carried-forward ones included. Exports use these as value labels.
export const choicesOf = (def, questionId) => allChoices(def, byId(def, questionId)).map(({ code, label }) => ({ code, label }));

// The loop a question repeats in, with every choice it can repeat for in choice order; null outside a loop.
// Exports make one set of variables per iteration.
export function loopFor(def, questionId) {
  const block = loopsOf(def).get(questionId);
  if (!block) return null;
  const limit = Array.isArray(block.codes) ? block.codes : null;
  return { id: block.id, over: block.over, iterations: choicesOf(def, block.over).filter(choice => !limit || limit.includes(choice.code)) };
}

function shownReason(def, { question, view, block, iteration }) {
  const rule = listOf(def, 'rules').find(item => item.kind === 'display' && item.target === question.id);
  if (rule) return { kind: 'display', ruleId: rule.id, text: `Shown by ${rule.id}: ${describe(def, rule.when)}` };
  if (isObject(question.carryForward)) {
    const labels = choicesFor(def, question, view).map(choice => choice.label).join(', ');
    return { kind: 'pipe', text: `Choices carried forward from ${question.carryForward.from}: ${labels}` };
  }
  const pipes = [...String(question.text ?? '').matchAll(PIPE)].filter(([, id]) => id !== LOOP_PIPE)
    .map(([, id]) => `${id}: ${answerText(def, byId(def, id), view[id]) || '(no answer)'}`);
  if (pipes.length) return { kind: 'pipe', text: `Piped from ${pipes.join('; ')}` };
  if (block) return { kind: 'loop', text: `Repeated for ${iterationLabel(def, block, iteration)} (${block.id})` };
  return { text: 'Shown' };
}

// One entry per step for the builder's test-mode "why" panel, built from the same walk as `flow`, so the panel can
// never disagree with the tablet. A loop question has one entry per iteration, with `iteration` set to its code.
export function explainFlow(def, answers = {}, quotaCounts, options) {
  const run = walk(def, isObject(answers) ? answers : {}, quotaCounts, options);
  const entry = (question, iteration, rest) => ({ questionId: question.id, ...(iteration === null ? {} : { iteration }), ...rest });
  let after = { text: 'Not reached yet' };
  if (run.status === 'over_quota') after = { kind: 'quota', ruleId: run.quota.id, text: `Over quota ${run.quota.id} (${run.count} of ${run.quota.target})` };
  else if (run.rule) after = { kind: 'end', ruleId: run.rule.id, text: `Ended by ${run.rule.id} after ${run.rule.after} (${run.rule.status.replace('_', ' ')})` };
  return [
    ...run.steps.map(step => entry(step.question, step.iteration, step.shown ? { shown: true, ...shownReason(def, step) } : { shown: false, ...step.reason })),
    ...run.rest.map(step => entry(step.question, step.iteration, { shown: false, ...after })),
  ];
}

const problem = (path, message, severity = 'error') => ({ severity, path, message });

function answerProblem(def, question, value, answers) {
  const { type } = question;
  if (type === 'info') return 'this is information only, so it takes no answer.';
  if (CHOICE_TYPES.has(type)) {
    const codes = choicesFor(def, question, answers).map(choice => choice.code);
    if (type !== 'multi') return Number.isInteger(value) && codes.includes(value) ? null : 'the answer is not one of its choices.';
    const ok = Array.isArray(value) && value.every(code => Number.isInteger(code) && codes.includes(code)) && new Set(value).size === value.length;
    return ok ? null : 'the answers must be a list of its choices, each once.';
  }
  if (type === 'grid') {
    const { min, max } = scaleFor(question);
    const rows = (question.rows ?? []).map(row => row?.id);
    if (!isObject(value)) return 'the answer must give a point on the scale for each row.';
    for (const [row, point] of Object.entries(value)) {
      if (!rows.includes(row)) return `${row} is not a row of this grid.`;
      if (!Number.isInteger(point) || point < min || point > max) return `the answer for ${row} must be a whole number from ${min} to ${max}.`;
    }
    return question.required && rows.some(row => !isAnswered(value[row])) ? 'answer every row.' : null;
  }
  if (type === 'numeric') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 'the answer must be a number.';
    if (question.min !== undefined && value < question.min) return `the answer must be at least ${question.min}.`;
    if (question.max !== undefined && value > question.max) return `the answer must be at most ${question.max}.`;
    return null;
  }
  if (NUMBER_TYPES.has(type)) {
    const { min, max } = scaleFor(question);
    return Number.isInteger(value) && value >= min && value <= max ? null : `the answer must be a whole number from ${min} to ${max}.`;
  }
  if (typeof value !== 'string') return 'the answer must be text.';
  return value.length > TEXT_LIMITS[type] ? `the answer must be ${TEXT_LIMITS[type]} characters or fewer.` : null;
}

// Problems with a finished interview's answers. The server runs this on every sync and web submission and refuses
// the interview (422 invalid_answers) when there are any. With `quotaCounts`, the path stops where a full quota ends
// the interview, so the questions after that point are not required.
export function checkAnswers(def, answers, quotaCounts) {
  if (!isObject(answers)) return [problem('answers', 'The answers are missing.')];
  const run = walk(def, answers, quotaCounts ?? null, { done: true });
  const loops = loopsOf(def);
  const blocks = new Map([...loops.values()].map(block => [block.id, block]));
  const asked = new Set(run.steps.filter(step => step.shown).map(step => (step.block ? `${step.block.id}.${step.iteration}.${step.question.id}` : step.question.id)));
  const problems = [];
  for (const [id, value] of Object.entries(answers)) {
    const block = blocks.get(id);
    if (block) problems.push(...loopAnswerProblems(def, block, value, run.iterations.get(id) ?? [], asked));
    else if (!byId(def, id)) problems.push(problem(`answers.${id}`, `${id} is not a question in this survey.`));
    else if (loops.has(id)) problems.push(problem(`answers.${id}`, `${id} is repeated in ${loops.get(id).id}, so its answers go under ${loops.get(id).id}.`));
    else if (!asked.has(id) && isAnswered(value)) problems.push(problem(`answers.${id}`, `${id} has an answer but was not asked.`));
  }
  for (const step of run.steps.filter(item => item.shown)) {
    const { question, block, iteration } = step;
    const given = block ? groupOf(answers, block, iteration) : answers;
    const path = block ? `answers.${block.id}.${iteration}.${question.id}` : `answers.${question.id}`;
    const name = block ? `${question.id} (${iterationLabel(def, block, iteration)})` : question.id;
    if (!has(given, question.id)) {
      if (question.required && question.type !== 'info') problems.push(problem(path, `${name} is required.`));
      continue;
    }
    const message = answerProblem(def, question, given[question.id], step.view);
    if (message) problems.push(problem(path, `${name}: ${message}`));
  }
  return problems;
}

// Loop answers must be grouped by a code the loop repeated for, and hold only its questions that were asked.
function loopAnswerProblems(def, block, value, codes, asked) {
  if (!isObject(value)) return [problem(`answers.${block.id}`, `${block.id}: the answers must be grouped by the code they repeat for.`)];
  const problems = [];
  for (const [code, group] of Object.entries(value)) {
    const path = `answers.${block.id}.${code}`;
    if (!codes.some(item => String(item) === code)) {
      problems.push(problem(path, `${block.id} has answers for code ${code}, but it was not repeated for that code.`));
      continue;
    }
    if (!isObject(group)) {
      problems.push(problem(path, `${block.id} ${code}: the answers must be keyed by question.`));
      continue;
    }
    for (const [id, answer] of Object.entries(group)) {
      if (!block.ids.includes(id)) problems.push(problem(`${path}.${id}`, `${id} is not a question in ${block.id}.`));
      else if (!asked.has(`${block.id}.${code}.${id}`) && isAnswered(answer)) {
        problems.push(problem(`${path}.${id}`, `${id} (${iterationLabel(def, block, Number(code))}) has an answer but was not asked.`));
      }
    }
  }
  return problems;
}

function scaleProblems(question, path, name) {
  if (question.type === 'nps') return question.scale === undefined ? [] : [problem(`${path}.scale`, `${name} is NPS, which is always 0 to 10, so it takes no scale.`)];
  const { scale } = question;
  if (scale === undefined || scale === 'standard') return [];
  if (!isObject(scale)) return [problem(`${path}.scale`, `${name} needs a scale with min, max and two end labels, or "standard".`)];
  const problems = [];
  if (!Number.isInteger(scale.min) || !Number.isInteger(scale.max) || scale.min >= scale.max) {
    problems.push(problem(`${path}.scale`, `${name} needs a scale whose min and max are whole numbers, with min below max.`));
  } else if (scale.max - scale.min + 1 > MAX_SCALE_POINTS) {
    problems.push(problem(`${path}.scale`, `${name} has more than ${MAX_SCALE_POINTS} points on its scale.`));
  }
  if (!Array.isArray(scale.labels) || scale.labels.length !== 2 || !scale.labels.every(nonEmpty)) {
    problems.push(problem(`${path}.scale.labels`, `${name} needs a label for each end of its scale.`));
  }
  return problems;
}

// A question in a loop may use answers from its own loop; no other question may.
function loopReach(member, id, user) {
  const home = member.get(id);
  return home && home !== member.get(user) ? home : null;
}

function questionProblems(def, question, index, member) {
  const path = `questions[${index}]`;
  const name = nonEmpty(question.id) ? question.id : `Question ${index + 1}`;
  const { type } = question;
  const problems = [];
  if (CHOICE_TYPES.has(type) && question.carryForward !== undefined) {
    const { from, keep } = isObject(question.carryForward) ? question.carryForward : {};
    const source = byId(def, from);
    const where = `${path}.carryForward`;
    if (!source) problems.push(problem(where, `${name} carries choices forward from ${from ?? 'a question'} that is not in the survey.`));
    else if (indexOf(def, from) >= index) problems.push(problem(where, `${name} carries choices forward from ${from}, which is not asked before it.`));
    else if (!['single', 'multi'].includes(source.type)) problems.push(problem(where, `${name} can carry choices forward only from a single or multi question.`));
    else if (loopReach(member, from, question.id)) problems.push(problem(where, `${name} carries choices forward from ${from}, which is repeated in ${member.get(from)}, so only questions in ${member.get(from)} can use it.`));
    if (!['selected', 'not_selected'].includes(keep)) problems.push(problem(where, `${name} must keep the "selected" or "not_selected" choices.`));
    if (Array.isArray(question.choices) ? question.choices.length : question.choices !== undefined) {
      problems.push(problem(`${path}.choices`, `${name} carries its choices forward, so its own choice list must be empty.`));
    }
  } else if (CHOICE_TYPES.has(type)) {
    const choices = Array.isArray(question.choices) ? question.choices : [];
    if (!choices.length) problems.push(problem(`${path}.choices`, `${name} needs at least one choice.`));
    const codes = new Set();
    choices.forEach((choice, position) => {
      const where = `${path}.choices[${position}]`;
      if (!isObject(choice) || !Number.isInteger(choice.code)) problems.push(problem(where, `${name} choice ${position + 1} needs a whole-number code.`));
      else if (codes.has(choice.code)) problems.push(problem(where, `${name} uses code ${choice.code} for more than one choice.`));
      else codes.add(choice.code);
      if (!nonEmpty(choice?.label)) problems.push(problem(where, `${name} choice ${position + 1} needs a label.`));
    });
    if (choices.length && choices.every(choice => choice?.hidden)) problems.push(problem(`${path}.choices`, `${name} has every choice hidden.`));
  }
  if (type === 'grid') {
    const rows = Array.isArray(question.rows) ? question.rows : [];
    if (!rows.length) problems.push(problem(`${path}.rows`, `${name} needs at least one row.`));
    const ids = new Set();
    rows.forEach((row, position) => {
      const where = `${path}.rows[${position}]`;
      if (!isObject(row) || !ROW_ID.test(row.id ?? '')) problems.push(problem(where, `${name} row ${position + 1} needs an id of up to 16 letters, numbers or _.`));
      else if (ids.has(row.id)) problems.push(problem(where, `${name} uses row id ${row.id} more than once.`));
      else ids.add(row.id);
      if (!nonEmpty(row?.label)) problems.push(problem(where, `${name} row ${position + 1} needs a label.`));
    });
  }
  if (SCALE_TYPES.has(type) || type === 'nps') problems.push(...scaleProblems(question, path, name));
  if (type === 'numeric') {
    const bad = ['min', 'max'].some(key => question[key] !== undefined && !Number.isFinite(question[key]));
    if (bad || (question.min !== undefined && question.max !== undefined && question.min > question.max)) {
      problems.push(problem(path, `${name} needs a min and max that are numbers, with min not above max.`));
    }
  }
  for (const [, id] of String(question.text ?? '').matchAll(PIPE)) {
    const source = byId(def, id);
    if (id === LOOP_PIPE) {
      if (!member.has(question.id)) problems.push(problem(`${path}.text`, `${name} writes in {{loop}}, but it is not in a "repeat for each" block.`));
    } else if (!source) problems.push(problem(`${path}.text`, `${name} writes in {{${id}}}, which is not in the survey.`));
    else if (indexOf(def, id) >= index) problems.push(problem(`${path}.text`, `${name} writes in {{${id}}}, which is not asked before it.`));
    else if (['grid', 'info'].includes(source.type)) problems.push(problem(`${path}.text`, `${name} cannot write in {{${id}}}, a ${source.type} question.`));
    else if (loopReach(member, id, question.id)) problems.push(problem(`${path}.text`, `${name} writes in {{${id}}}, which is repeated in ${member.get(id)}, so only questions in ${member.get(id)} can use it.`));
  }
  return problems;
}

function conditionKind(question, cond) {
  if (question.type === 'grid') return cond.row === undefined ? 'text' : 'number';
  if (question.type === 'multi') return 'multi';
  if (CHOICE_TYPES.has(question.type)) return 'choice';
  return NUMBER_TYPES.has(question.type) ? 'number' : 'text';
}

// The operators a condition may use on a question, or on one row of a grid. The builder offers only these.
export const operatorsFor = (question, row) => (question ? OPS[conditionKind(question, { row })] : []);

// `limit`: a condition may use only questions before this index (null: any question). `scope`: the loop the rule acts
// in, the only loop whose questions it may use (null: outside every loop).
function conditionProblems(def, cond, limit, path, name, scope = null, member = membership(def)) {
  if (!isObject(cond)) return [problem(path, `${name} needs a condition.`)];
  if (cond.all !== undefined || cond.any !== undefined) {
    const key = cond.all !== undefined ? 'all' : 'any';
    const group = cond[key];
    if (!Array.isArray(group) || !group.length) return [problem(path, `${name} has an empty "${key}" group.`)];
    return group.flatMap((item, position) => conditionProblems(def, item, limit, `${path}.${key}[${position}]`, name, scope, member));
  }
  const question = byId(def, cond.question);
  if (!question) return [problem(path, `${name} uses ${cond.question ?? 'a question'}, which is not in the survey.`)];
  if (limit !== null && indexOf(def, question.id) >= limit) return [problem(path, `${name} uses ${question.id}, which is not asked before it.`)];
  const home = member.get(question.id);
  if (home && home !== scope) return [problem(path, `${name} uses ${question.id}, which is repeated in ${home}, so only rules inside ${home} can use it.`)];
  if (question.type === 'info') return [problem(path, `${name} uses ${question.id}, which is information only and has no answer.`)];
  if (cond.row !== undefined && question.type !== 'grid') return [problem(path, `${name} names a row, but ${question.id} is not a grid.`)];
  if (cond.row !== undefined && !(question.rows ?? []).some(row => row?.id === cond.row)) {
    return [problem(path, `${name} uses row ${cond.row}, which ${question.id} does not have.`)];
  }
  if (!OPS[conditionKind(question, cond)].includes(cond.op)) return [problem(path, `${name} cannot use "${cond.op}" on ${question.id}.`)];
  const codes = CHOICE_TYPES.has(question.type) ? allChoices(def, question).map(choice => choice.code) : null;
  const valid = value => (codes ? codes.includes(value) : typeof value === 'number' && Number.isFinite(value));
  const bad = [problem(path, `${name} has a value that ${question.id} cannot have.`)];
  switch (cond.op) {
    case 'answered':
    case 'not_answered': return [];
    case 'any_of':
    case 'none_of': return Array.isArray(cond.value) && cond.value.length && cond.value.every(valid) ? [] : bad;
    case 'count_gte': return Number.isInteger(cond.value) && cond.value > 0 ? [] : [problem(path, `${name} needs a count of 1 or more.`)];
    case 'between': return Array.isArray(cond.value) && cond.value.length === 2 && cond.value.every(valid) && cond.value[0] <= cond.value[1] ? [] : bad;
    default: return valid(cond.value) ? [] : bad;
  }
}

function blockIdProblems(item, path, name, ids) {
  if (!BLOCK_ID.test(item.id ?? '')) return [problem(`${path}.id`, `${name} needs an upper-case id such as R1, Q1 or L1.`)];
  if (ids.has(item.id)) return [problem(`${path}.id`, `${item.id} is used by more than one rule, quota or loop.`)];
  ids.add(item.id);
  return [];
}

function ruleProblems(def, rule, position, ids, member) {
  const path = `rules[${position}]`;
  if (!isObject(rule)) return [problem(path, `Rule ${position + 1} is empty.`)];
  const name = nonEmpty(rule.id) ? rule.id : `Rule ${position + 1}`;
  const problems = blockIdProblems(rule, path, name, ids);
  if (rule.kind === 'display') {
    const index = indexOf(def, rule.target);
    if (index === -1) return [...problems, problem(`${path}.target`, `${name} shows ${rule.target ?? 'a question'}, which is not in the survey.`)];
    return [...problems, ...conditionProblems(def, rule.when, index, `${path}.when`, name, member.get(rule.target) ?? null, member)];
  }
  if (!['skip', 'end'].includes(rule.kind)) return [...problems, problem(`${path}.kind`, `${name} must be a display, skip or end rule.`)];
  const after = indexOf(def, rule.after);
  if (after === -1) return [...problems, problem(`${path}.after`, `${name} runs after ${rule.after ?? 'a question'}, which is not in the survey.`)];
  if (rule.kind === 'skip') {
    const to = indexOf(def, rule.to);
    if (to === -1) problems.push(problem(`${path}.to`, `${name} jumps to ${rule.to ?? 'a question'}, which is not in the survey.`));
    else if (to <= after) problems.push(problem(`${path}.to`, `${name} jumps back from ${rule.after} to ${rule.to}. Rules can only jump forward.`));
    else if (member.has(rule.after) && member.get(rule.to) !== member.get(rule.after)) {
      problems.push(problem(`${path}.to`, `${name} jumps from ${rule.after} out of ${member.get(rule.after)}. A skip inside a loop must stay in it.`));
    } else if (!member.has(rule.after) && member.has(rule.to) && rule.to !== firstIn(def, member, member.get(rule.to))) {
      const loop = member.get(rule.to);
      problems.push(problem(`${path}.to`, `${name} jumps into the middle of ${loop}. Jump to its first question, ${firstIn(def, member, loop)}, or past its last.`));
    } else if (to === after + 1) problems.push(problem(`${path}.to`, `${name} jumps to ${rule.to}, the very next question, so it changes nothing.`, 'warning'));
  } else if (!END_STATUSES.includes(rule.status)) {
    problems.push(problem(`${path}.status`, `${name} must end the interview as "complete" or "screened_out".`));
  }
  return [...problems, ...conditionProblems(def, rule.when, after + 1, `${path}.when`, name, member.get(rule.after) ?? null, member)];
}

function quotaProblems(def, quota, position, ids, member) {
  const path = `quotas[${position}]`;
  if (!isObject(quota)) return [problem(path, `Quota ${position + 1} is empty.`)];
  const name = nonEmpty(quota.id) ? quota.id : `Quota ${position + 1}`;
  const problems = blockIdProblems(quota, path, name, ids);
  if (!nonEmpty(quota.label)) problems.push(problem(`${path}.label`, `${name} needs a label.`));
  if (!Number.isInteger(quota.target) || quota.target < 1) problems.push(problem(`${path}.target`, `${name} needs a target of 1 or more.`));
  if (!['end', 'continue'].includes(quota.onFull)) problems.push(problem(`${path}.onFull`, `${name} must say what happens when it is full: "end" or "continue".`));
  return [...problems, ...conditionProblems(def, quota.when, null, `${path}.when`, name, null, member)];
}

const firstIn = (def, member, loop) => questionsOf(def).find(question => member.get(question.id) === loop)?.id;

// `claimed`: the loop each question is already in, shared across loops.
function loopProblems(def, loop, position, ids, claimed) {
  const path = `loops[${position}]`;
  if (!isObject(loop)) return [problem(path, `Loop ${position + 1} is empty.`)];
  const name = nonEmpty(loop.id) ? loop.id : `Loop ${position + 1}`;
  const problems = blockIdProblems(loop, path, name, ids);
  if (!nonEmpty(loop.label)) problems.push(problem(`${path}.label`, `${name} needs a label.`));
  const over = byId(def, loop.over);
  if (!over) problems.push(problem(`${path}.over`, `${name} repeats for each answer at ${loop.over ?? 'a question'}, which is not in the survey.`));
  else if (over.type !== 'multi') problems.push(problem(`${path}.over`, `${name} can repeat only for each answer at a multi question, and ${over.id} is ${over.type}.`));
  const listed = Array.isArray(loop.questions) ? loop.questions : [];
  if (!listed.length) return [...problems, problem(`${path}.questions`, `${name} needs at least one question to repeat.`)];
  const indexes = [];
  listed.forEach((id, n) => {
    const where = `${path}.questions[${n}]`;
    const index = indexOf(def, id);
    if (index === -1) problems.push(problem(where, `${name} repeats ${id}, which is not in the survey.`));
    else if (claimed.has(id)) problems.push(problem(where, `${id} is in more than one loop, or listed twice.`));
    else {
      claimed.set(id, name);
      indexes.push(index);
    }
  });
  if (indexes.length) {
    const start = Math.min(...indexes);
    if (Math.max(...indexes) - start + 1 !== indexes.length) {
      problems.push(problem(`${path}.questions`, `${name} must repeat questions that sit together, with no other question between them.`));
    }
    if (over && start <= indexOf(def, over.id)) problems.push(problem(`${path}.questions`, `${name} must repeat questions asked after ${over.id}.`));
  }
  if (loop.codes !== undefined) {
    const codes = allChoices(def, over).map(choice => choice.code);
    if (!Array.isArray(loop.codes) || !loop.codes.length || !loop.codes.every(code => codes.includes(code))) {
      problems.push(problem(`${path}.codes`, `${name} can be limited only to codes that ${loop.over} has.`));
    }
  }
  return problems;
}

// A new version must keep every locked question, its type, its choice codes and its row ids, so trend data lines up.
function lockedProblems(def, locked) {
  const problems = [];
  const loops = listOf(def, 'loops');
  for (const old of listOf(locked, 'loops')) {
    const now = loops.findIndex(loop => loop.id === old.id);
    if (now === -1) problems.push(problem('loops', `${old.id} is in a launched version, so it cannot be removed.`));
    else if (loops[now].over !== old.over) {
      problems.push(problem(`loops[${now}].over`, `${old.id} was launched repeating for each answer at ${old.over}, so it must still repeat for ${old.over}.`));
    }
  }
  const [before, after] = [membership(locked), membership(def)];
  for (const old of questionsOf(locked)) {
    const index = indexOf(def, old.id);
    if (index === -1) {
      problems.push(problem('questions', `${old.id} is in a launched version, so it cannot be removed. Hide it with a display rule instead.`));
      continue;
    }
    const question = questionsOf(def)[index];
    const path = `questions[${index}]`;
    if (before.get(old.id) !== after.get(old.id)) {
      problems.push(problem(path, before.has(old.id)
        ? `${old.id} was launched inside ${before.get(old.id)}, so it must stay in ${before.get(old.id)}.`
        : `${old.id} was launched outside any loop, so it cannot move into ${after.get(old.id)}.`));
    }
    if (question.type !== old.type) {
      problems.push(problem(`${path}.type`, `${old.id} was launched as ${old.type}, so its type cannot change. Add a new question instead.`));
      continue;
    }
    if (CHOICE_TYPES.has(old.type) && !isObject(old.carryForward)) {
      const choices = Array.isArray(question.choices) ? question.choices.filter(isObject) : [];
      for (const choice of Array.isArray(old.choices) ? old.choices.filter(isObject) : []) {
        const now = choices.findIndex(item => item.code === choice.code);
        if (now === -1) {
          problems.push(problem(`${path}.choices`, `${old.id} code ${choice.code} (${choice.label}) is in a launched version, so it cannot be removed. Hide it instead.`));
        } else if (choices[now].label !== choice.label) {
          problems.push(problem(`${path}.choices[${now}]`, `${old.id} code ${choice.code} was "${choice.label}" and is now "${choices[now].label}". Make sure it still means the same answer, or the waves will not compare.`, 'warning'));
        }
      }
    }
    if (old.type === 'grid') {
      const rows = new Set((Array.isArray(question.rows) ? question.rows : []).map(row => row?.id));
      for (const row of Array.isArray(old.rows) ? old.rows.filter(isObject) : []) {
        if (!rows.has(row.id)) problems.push(problem(`${path}.rows`, `${old.id} row ${row.id} (${row.label}) is in a launched version, so it cannot be removed.`));
      }
    }
  }
  return problems;
}

// The dashboard's measures (Release 2), each read from one question of its own type.
export const MEASURES = { csat: 'csat', loyalty: 'loyalty', nps: 'nps' };
const CUT_TYPES = new Set(['single', 'dropdown']);

// What the dashboard reports on. `reporting: { csat?, loyalty?, nps? }` names the question for a measure; without it
// a measure uses the only question of its type. The measures repeat together: one rating per interview, or one per
// iteration when they sit in a loop (`loop`). A survey can be cut by a single or dropdown question asked once per
// rating, or by the loop's iterations.
export function reportingOf(def) {
  const named = isObject(def?.reporting) ? def.reporting : {};
  const measures = {};
  for (const [measure, type] of Object.entries(MEASURES)) {
    const only = questionsOf(def).filter(question => question.type === type);
    const id = named[measure] ?? (only.length === 1 ? only[0].id : null);
    measures[measure] = byId(def, id)?.type === type ? id : null;
  }
  const loopOf = id => loopFor(def, id)?.id ?? null;
  const first = Object.values(measures).find(Boolean);
  const loop = first ? loopOf(first) : null;
  for (const measure of Object.keys(measures)) if (measures[measure] && loopOf(measures[measure]) !== loop) measures[measure] = null;
  const block = listOf(def, 'loops').find(item => item.id === loop);
  const cuts = [
    ...(block ? [{ id: block.id, label: nonEmpty(block.label) ? block.label : block.id }] : []),
    ...questionsOf(def).filter(question => CUT_TYPES.has(question.type) && [null, loop].includes(loopOf(question.id)))
      .map(question => ({ id: question.id, label: String(question.text ?? question.id) })),
  ];
  return { measures, loop, cuts };
}

function reportingProblems(def, member) {
  if (def.reporting === undefined) return [];
  if (!isObject(def.reporting)) return [problem('reporting', 'Reporting must name the questions for csat, loyalty and nps.')];
  const problems = [];
  const places = new Set();
  for (const [measure, id] of Object.entries(def.reporting)) {
    const path = `reporting.${measure}`;
    if (!Object.hasOwn(MEASURES, measure)) {
      problems.push(problem(path, `The dashboard has no measure "${measure}". Use csat, loyalty or nps.`));
    } else if (byId(def, id)?.type !== MEASURES[measure]) {
      problems.push(problem(path, `The ${measure} measure needs a ${MEASURES[measure]} question.`));
    } else places.add(member.get(id) ?? null);
  }
  if (places.size > 1) problems.push(problem('reporting', 'The dashboard measures must all be inside the same loop, or all outside loops.'));
  return problems;
}

// Problems with a definition, each { severity, path, message }. Launch refuses any error; the builder shows all of
// them as you edit. `locked` is the newest launched version, if there is one.
export function validate(def, { locked } = {}) {
  if (!isObject(def)) return [problem('', 'The survey definition is missing.')];
  const problems = [];
  if (def.schema !== SCHEMA) problems.push(problem('schema', `The survey definition must say "schema": ${SCHEMA}.`));
  if (!Array.isArray(def.questions) || !def.questions.length) problems.push(problem('questions', 'Add at least one question.'));
  const questionIds = new Set();
  const member = membership(def);
  (Array.isArray(def.questions) ? def.questions : []).forEach((question, index) => {
    const path = `questions[${index}]`;
    if (!isObject(question)) return problems.push(problem(path, `Question ${index + 1} is empty.`));
    const name = nonEmpty(question.id) ? question.id : `Question ${index + 1}`;
    if (!QUESTION_ID.test(question.id ?? '')) {
      problems.push(problem(`${path}.id`, `${name} needs an id of up to 24 lower-case letters, numbers or _, starting with a letter.`));
    } else if (question.id === LOOP_PIPE) {
      problems.push(problem(`${path}.id`, '"loop" is kept for {{loop}}, so no question can use it as its id.'));
    } else if (questionIds.has(question.id)) problems.push(problem(`${path}.id`, `${question.id} is used by more than one question.`));
    questionIds.add(question.id);
    if (!QUESTION_TYPES.includes(question.type)) return problems.push(problem(`${path}.type`, `${name} has an unknown type "${question.type}".`));
    if (!nonEmpty(question.text)) problems.push(problem(`${path}.text`, `${name} needs question text.`));
    if (question.type === 'info' && question.required) problems.push(problem(`${path}.required`, `${name} is information only, so it cannot be required.`));
    problems.push(...questionProblems(def, question, index, member));
  });
  if (!isObject(def.consent) || !nonEmpty(def.consent.text)) problems.push(problem('consent.text', 'Add the consent text people see before they start.'));
  if (isObject(def.consent) && typeof def.consent.gps !== 'boolean') problems.push(problem('consent.gps', 'Say whether consent covers recording location (gps true or false).'));
  const ids = new Set();
  for (const key of ['rules', 'quotas', 'loops']) {
    if (def[key] !== undefined && !Array.isArray(def[key])) problems.push(problem(key, `${key[0].toUpperCase()}${key.slice(1)} must be a list.`));
  }
  const claimed = new Map();
  (Array.isArray(def.loops) ? def.loops : []).forEach((loop, position) => problems.push(...loopProblems(def, loop, position, ids, claimed)));
  listOf(def, 'loops').forEach(loop => {
    if (claimed.has(loop.over)) {
      const position = def.loops.indexOf(loop);
      problems.push(problem(`loops[${position}].over`, `${loop.id} repeats for ${loop.over}, which is itself repeated in ${claimed.get(loop.over)}. Loops cannot sit inside loops.`));
    }
  });
  (Array.isArray(def.rules) ? def.rules : []).forEach((rule, position) => problems.push(...ruleProblems(def, rule, position, ids, member)));
  (Array.isArray(def.quotas) ? def.quotas : []).forEach((quota, position) => problems.push(...quotaProblems(def, quota, position, ids, member)));
  problems.push(...reportingProblems(def, member));
  if (isObject(locked)) problems.push(...lockedProblems(def, locked));
  return problems;
}
