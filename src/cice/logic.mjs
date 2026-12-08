// The CICE survey definition and its logic engine. The builder's test mode, the field tablet, the web link and the
// server all run this file, so every screen and the stored data agree on which questions an interview asks.
// Contract: document "API shape: CICE survey platform" (draft 3) on GRE-7883, sections 4 and 5.
// Loop blocks (section 4) come in the next change; until then `validate` refuses a definition that uses them.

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

const pipeText = (def, text, answers) => String(text ?? '').replace(PIPE, (_, id) => answerText(def, byId(def, id), answers[id]));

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

// How far the interview has gone. `done`: all of it (the server, on a finished interview). `from`: the question the
// screen is leaving. Otherwise the furthest question that has an answer.
function passedIndex(def, answers, { from, done } = {}) {
  const questions = questionsOf(def);
  if (done) return questions.length - 1;
  if (from !== undefined && from !== null) {
    const index = indexOf(def, from);
    if (index === -1) throw new Error(`${from} is not a question in this survey.`);
    return index;
  }
  return questions.reduce((furthest, question, index) => (has(answers, question.id) ? index : furthest), -1);
}

// Walks the survey from the start. Only answers to questions on the path count, so an answer left behind after the
// interviewer went back and changed an earlier one can never steer the flow. Skip and end rules after a question act
// only once the interview has passed that question.
function walk(def, answers, quotaCounts, options) {
  const questions = questionsOf(def);
  const passed = passedIndex(def, answers, options);
  const visible = [];
  const seen = {};
  const skippedBy = new Map();
  let index = 0;
  while (index < questions.length) {
    const question = questions[index];
    if (hiddenBy(def, question, seen)) {
      index += 1;
      continue;
    }
    visible.push(question.id);
    if (index > passed) return { visible, seen, skippedBy, next: question.id, status: 'in_progress', endedBy: null, stopIndex: index };
    if (has(answers, question.id)) seen[question.id] = answers[question.id];
    const full = fullQuota(def, seen, quotaCounts, index);
    if (full) return { visible, seen, skippedBy, next: null, status: 'over_quota', endedBy: full.quota.id, stopIndex: index, ...full };
    const rule = ruleAfter(def, question.id, seen);
    if (rule?.kind === 'end') return { visible, seen, skippedBy, next: null, status: rule.status, endedBy: rule.id, stopIndex: index, rule };
    const to = rule ? indexOf(def, rule.to) : -1;
    if (to > index) {
      for (let skipped = index + 1; skipped < to; skipped += 1) skippedBy.set(questions[skipped].id, rule);
      index = to;
      continue;
    }
    index += 1;
  }
  return { visible, seen, skippedBy, next: null, status: 'complete', endedBy: null, stopIndex: questions.length };
}

// Where the interview is: the next question to show, the questions shown so far (and the next), and how it ended.
// `options.from` is the question the screen is leaving (needed to move past an info or unanswered optional question);
// `options.done` marks a finished interview, as the server sees it.
export function flow(def, answers = {}, quotaCounts, options) {
  const run = walk(def, isObject(answers) ? answers : {}, quotaCounts, options);
  return { next: run.next, iteration: null, visible: run.visible, status: run.status, endedBy: run.endedBy };
}

// A question as the respondent sees it: pipes filled in and carried-forward choices applied.
export function render(def, questionId, answers = {}) {
  const question = byId(def, questionId);
  if (!question) throw new Error(`${questionId} is not a question in this survey.`);
  const safe = isObject(answers) ? answers : {};
  return { text: pipeText(def, question.text, safe), choices: choicesFor(def, question, safe), scale: scaleFor(question) };
}

// The quotas a finished interview counts towards.
export function quotaFor(def, answers = {}) {
  const { seen } = walk(def, isObject(answers) ? answers : {}, null, { done: true });
  return listOf(def, 'quotas').filter(quota => evaluate(quota.when, seen)).map(quota => quota.id);
}

function shownReason(def, question, answers) {
  const rule = listOf(def, 'rules').find(item => item.kind === 'display' && item.target === question.id);
  if (rule) return { kind: 'display', ruleId: rule.id, text: `Shown by ${rule.id}: ${describe(def, rule.when)}` };
  if (isObject(question.carryForward)) {
    const labels = choicesFor(def, question, answers).map(choice => choice.label).join(', ');
    return { kind: 'pipe', text: `Choices carried forward from ${question.carryForward.from}: ${labels}` };
  }
  const pipes = [...String(question.text ?? '').matchAll(PIPE)]
    .map(([, id]) => `${id}: ${answerText(def, byId(def, id), answers[id]) || '(no answer)'}`);
  if (pipes.length) return { kind: 'pipe', text: `Piped from ${pipes.join('; ')}` };
  return { text: 'Shown' };
}

// One entry per question for the builder's test-mode "why" panel, built from the same walk as `flow`, so the panel
// can never disagree with the tablet.
export function explainFlow(def, answers = {}, quotaCounts, options) {
  const run = walk(def, isObject(answers) ? answers : {}, quotaCounts, options);
  const shown = new Set(run.visible);
  return questionsOf(def).map((question, index) => {
    const entry = { questionId: question.id, shown: shown.has(question.id) };
    if (entry.shown) return { ...entry, ...shownReason(def, question, run.seen) };
    if (index > run.stopIndex && run.status === 'over_quota') {
      return { ...entry, kind: 'quota', ruleId: run.quota.id, text: `Over quota ${run.quota.id} (${run.count} of ${run.quota.target})` };
    }
    if (index > run.stopIndex && run.rule) {
      return { ...entry, kind: 'end', ruleId: run.rule.id, text: `Ended by ${run.rule.id} after ${run.rule.after} (${run.rule.status.replace('_', ' ')})` };
    }
    if (index > run.stopIndex) return { ...entry, text: 'Not reached yet' };
    const rule = run.skippedBy.get(question.id);
    if (rule) return { ...entry, kind: 'skip', ruleId: rule.id, text: `Skipped by ${rule.id} after ${rule.after}` };
    return { ...entry, ...hiddenBy(def, question, run.seen) };
  });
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
// the interview (422 invalid_answers) when there are any.
export function checkAnswers(def, answers) {
  if (!isObject(answers)) return [problem('answers', 'The answers are missing.')];
  const run = walk(def, answers, null, { done: true });
  const asked = new Set(run.visible);
  const problems = [];
  for (const [id, value] of Object.entries(answers)) {
    if (!byId(def, id)) problems.push(problem(`answers.${id}`, `${id} is not a question in this survey.`));
    else if (!asked.has(id) && isAnswered(value)) problems.push(problem(`answers.${id}`, `${id} has an answer but was not asked.`));
  }
  for (const id of run.visible) {
    const question = byId(def, id);
    if (!has(answers, id)) {
      if (question.required && question.type !== 'info') problems.push(problem(`answers.${id}`, `${id} is required.`));
      continue;
    }
    const message = answerProblem(def, question, answers[id], run.seen);
    if (message) problems.push(problem(`answers.${id}`, `${id}: ${message}`));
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

function questionProblems(def, question, index) {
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
    if (!source) problems.push(problem(`${path}.text`, `${name} writes in {{${id}}}, which is not in the survey.`));
    else if (indexOf(def, id) >= index) problems.push(problem(`${path}.text`, `${name} writes in {{${id}}}, which is not asked before it.`));
    else if (['grid', 'info'].includes(source.type)) problems.push(problem(`${path}.text`, `${name} cannot write in {{${id}}}, a ${source.type} question.`));
  }
  return problems;
}

function conditionKind(question, cond) {
  if (question.type === 'grid') return cond.row === undefined ? 'text' : 'number';
  if (question.type === 'multi') return 'multi';
  if (CHOICE_TYPES.has(question.type)) return 'choice';
  return NUMBER_TYPES.has(question.type) ? 'number' : 'text';
}

// `limit`: a condition may use only questions before this index (null: any question).
function conditionProblems(def, cond, limit, path, name) {
  if (!isObject(cond)) return [problem(path, `${name} needs a condition.`)];
  if (cond.all !== undefined || cond.any !== undefined) {
    const key = cond.all !== undefined ? 'all' : 'any';
    const group = cond[key];
    if (!Array.isArray(group) || !group.length) return [problem(path, `${name} has an empty "${key}" group.`)];
    return group.flatMap((item, position) => conditionProblems(def, item, limit, `${path}.${key}[${position}]`, name));
  }
  const question = byId(def, cond.question);
  if (!question) return [problem(path, `${name} uses ${cond.question ?? 'a question'}, which is not in the survey.`)];
  if (limit !== null && indexOf(def, question.id) >= limit) return [problem(path, `${name} uses ${question.id}, which is not asked before it.`)];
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
  if (!BLOCK_ID.test(item.id ?? '')) return [problem(`${path}.id`, `${name} needs an upper-case id such as R1 or Q1.`)];
  if (ids.has(item.id)) return [problem(`${path}.id`, `${item.id} is used by more than one rule, quota or loop.`)];
  ids.add(item.id);
  return [];
}

function ruleProblems(def, rule, position, ids) {
  const path = `rules[${position}]`;
  if (!isObject(rule)) return [problem(path, `Rule ${position + 1} is empty.`)];
  const name = nonEmpty(rule.id) ? rule.id : `Rule ${position + 1}`;
  const problems = blockIdProblems(rule, path, name, ids);
  if (rule.kind === 'display') {
    const index = indexOf(def, rule.target);
    if (index === -1) return [...problems, problem(`${path}.target`, `${name} shows ${rule.target ?? 'a question'}, which is not in the survey.`)];
    return [...problems, ...conditionProblems(def, rule.when, index, `${path}.when`, name)];
  }
  if (!['skip', 'end'].includes(rule.kind)) return [...problems, problem(`${path}.kind`, `${name} must be a display, skip or end rule.`)];
  const after = indexOf(def, rule.after);
  if (after === -1) return [...problems, problem(`${path}.after`, `${name} runs after ${rule.after ?? 'a question'}, which is not in the survey.`)];
  if (rule.kind === 'skip') {
    const to = indexOf(def, rule.to);
    if (to === -1) problems.push(problem(`${path}.to`, `${name} jumps to ${rule.to ?? 'a question'}, which is not in the survey.`));
    else if (to <= after) problems.push(problem(`${path}.to`, `${name} jumps back from ${rule.after} to ${rule.to}. Rules can only jump forward.`));
    else if (to === after + 1) problems.push(problem(`${path}.to`, `${name} jumps to ${rule.to}, the very next question, so it changes nothing.`, 'warning'));
  } else if (!END_STATUSES.includes(rule.status)) {
    problems.push(problem(`${path}.status`, `${name} must end the interview as "complete" or "screened_out".`));
  }
  return [...problems, ...conditionProblems(def, rule.when, after + 1, `${path}.when`, name)];
}

function quotaProblems(def, quota, position, ids) {
  const path = `quotas[${position}]`;
  if (!isObject(quota)) return [problem(path, `Quota ${position + 1} is empty.`)];
  const name = nonEmpty(quota.id) ? quota.id : `Quota ${position + 1}`;
  const problems = blockIdProblems(quota, path, name, ids);
  if (!nonEmpty(quota.label)) problems.push(problem(`${path}.label`, `${name} needs a label.`));
  if (!Number.isInteger(quota.target) || quota.target < 1) problems.push(problem(`${path}.target`, `${name} needs a target of 1 or more.`));
  if (!['end', 'continue'].includes(quota.onFull)) problems.push(problem(`${path}.onFull`, `${name} must say what happens when it is full: "end" or "continue".`));
  return [...problems, ...conditionProblems(def, quota.when, null, `${path}.when`, name)];
}

// A new version must keep every locked question, its type, its choice codes and its row ids, so trend data lines up.
function lockedProblems(def, locked) {
  const problems = [];
  for (const old of questionsOf(locked)) {
    const index = indexOf(def, old.id);
    if (index === -1) {
      problems.push(problem('questions', `${old.id} is in a launched version, so it cannot be removed. Hide it with a display rule instead.`));
      continue;
    }
    const question = questionsOf(def)[index];
    const path = `questions[${index}]`;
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

// Problems with a definition, each { severity, path, message }. Launch refuses any error; the builder shows all of
// them as you edit. `locked` is the newest launched version, if there is one.
export function validate(def, { locked } = {}) {
  if (!isObject(def)) return [problem('', 'The survey definition is missing.')];
  const problems = [];
  if (def.schema !== SCHEMA) problems.push(problem('schema', `The survey definition must say "schema": ${SCHEMA}.`));
  if (!Array.isArray(def.questions) || !def.questions.length) problems.push(problem('questions', 'Add at least one question.'));
  const questionIds = new Set();
  (Array.isArray(def.questions) ? def.questions : []).forEach((question, index) => {
    const path = `questions[${index}]`;
    if (!isObject(question)) return problems.push(problem(path, `Question ${index + 1} is empty.`));
    const name = nonEmpty(question.id) ? question.id : `Question ${index + 1}`;
    if (!QUESTION_ID.test(question.id ?? '')) {
      problems.push(problem(`${path}.id`, `${name} needs an id of up to 24 lower-case letters, numbers or _, starting with a letter.`));
    } else if (questionIds.has(question.id)) problems.push(problem(`${path}.id`, `${question.id} is used by more than one question.`));
    questionIds.add(question.id);
    if (!QUESTION_TYPES.includes(question.type)) return problems.push(problem(`${path}.type`, `${name} has an unknown type "${question.type}".`));
    if (!nonEmpty(question.text)) problems.push(problem(`${path}.text`, `${name} needs question text.`));
    if (question.type === 'info' && question.required) problems.push(problem(`${path}.required`, `${name} is information only, so it cannot be required.`));
    problems.push(...questionProblems(def, question, index));
  });
  if (!isObject(def.consent) || !nonEmpty(def.consent.text)) problems.push(problem('consent.text', 'Add the consent text people see before they start.'));
  if (isObject(def.consent) && typeof def.consent.gps !== 'boolean') problems.push(problem('consent.gps', 'Say whether consent covers recording location (gps true or false).'));
  if (def.loops !== undefined && (!Array.isArray(def.loops) || def.loops.length)) {
    problems.push(problem('loops', '"Repeat for each" blocks are not ready yet. Remove them for now.'));
  }
  const ids = new Set();
  for (const key of ['rules', 'quotas']) {
    if (def[key] !== undefined && !Array.isArray(def[key])) problems.push(problem(key, `${key[0].toUpperCase()}${key.slice(1)} must be a list.`));
  }
  (Array.isArray(def.rules) ? def.rules : []).forEach((rule, position) => problems.push(...ruleProblems(def, rule, position, ids)));
  (Array.isArray(def.quotas) ? def.quotas : []).forEach((quota, position) => problems.push(...quotaProblems(def, quota, position, ids)));
  if (isObject(locked)) problems.push(...lockedProblems(def, locked));
  return problems;
}
