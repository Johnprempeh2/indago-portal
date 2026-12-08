// The CICE survey definition and its logic engine. The builder's test mode, the field tablet, the web link and the
// server all run this file, so every screen and the stored data agree on which questions an interview asks.
// Contract: document "API shape: CICE survey platform" on GRE-7883.

export const QUESTION_TYPES = ['single', 'multi', 'dropdown', 'loyalty', 'grid', 'scale', 'nps', 'csat', 'ces', 'numeric', 'text', 'comment', 'info'];
export const END = 'end';
export const OVER_QUOTA = 'over_quota';

const CHOICE_TYPES = new Set(['single', 'multi', 'dropdown', 'loyalty']);
const SOURCE_TYPES = new Set(['single', 'multi', 'dropdown']);
const SCALE_TYPES = new Set(['scale', 'csat', 'ces', 'grid']);
const STANDARD_SCALES = {
  scale: { min: 1, max: 5, labels: ['Very poor', 'Very good'] },
  grid: { min: 1, max: 5, labels: ['Very poor', 'Very good'] },
  csat: { min: 1, max: 5, labels: ['Very dissatisfied', 'Very satisfied'] },
  ces: { min: 1, max: 5, labels: ['Very difficult', 'Very easy'] },
};
const NPS_SCALE = { min: 0, max: 10, labels: ['Not at all likely', 'Extremely likely'] };
const MAX_SCALE_POINTS = 11;
const TEXT_LIMITS = { text: 500, comment: 5000 };
// Question ids become SPSS variable names, so they follow its rules.
const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const ROW_PATTERN = /^[A-Za-z0-9_]{1,32}$/;
const PIPE_PATTERN = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;
const RULE_KINDS = ['display', 'skip', 'branch'];
const OPS = {
  choice: ['answered', 'not_answered', 'is', 'is_not', 'any_of', 'none_of'],
  multi: ['answered', 'not_answered', 'any_of', 'none_of', 'includes', 'excludes', 'count_gte'],
  number: ['answered', 'not_answered', 'is', 'is_not', 'any_of', 'none_of', 'gte', 'lte', 'between'],
  text: ['answered', 'not_answered'],
};

const questionsOf = def => (Array.isArray(def?.questions) ? def.questions.filter(q => q && typeof q === 'object') : []);
const rulesOf = def => (Array.isArray(def?.rules) ? def.rules.filter(r => r && typeof r === 'object') : []);
const quotasOf = def => (Array.isArray(def?.quotas) ? def.quotas.filter(q => q && typeof q === 'object') : []);
const byId = (def, id) => questionsOf(def).find(q => q.id === id);
const indexOf = (def, id) => questionsOf(def).findIndex(q => q.id === id);
const nonEmpty = value => typeof value === 'string' && value.trim() !== '';
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isAnswered = value => value !== undefined && value !== null && value !== ''
  && !(Array.isArray(value) && !value.length) && !(isObject(value) && !Object.keys(value).length);

export function scaleFor(question) {
  if (question?.type === 'nps') return NPS_SCALE;
  if (!SCALE_TYPES.has(question?.type)) return null;
  return question.scale === undefined || question.scale === 'standard' ? STANDARD_SCALES[question.type] : question.scale;
}

// Every choice a question can have, hidden ones included, following carry-forward back to its source.
function allChoices(def, question, depth = 0) {
  if (!CHOICE_TYPES.has(question?.type) || depth > 50) return [];
  if (question.choicesFrom) {
    const source = byId(def, question.choicesFrom.question);
    return source && indexOf(def, source.id) < indexOf(def, question.id) ? allChoices(def, source, depth + 1) : [];
  }
  return Array.isArray(question.choices) ? question.choices.filter(isObject) : [];
}

export function choicesFor(def, question, answers = {}) {
  if (!CHOICE_TYPES.has(question?.type)) return [];
  if (question.choicesFrom) {
    const source = byId(def, question.choicesFrom.question);
    if (!source || indexOf(def, source.id) >= indexOf(def, question.id)) return [];
    const picked = new Set([answers[source.id]].flat());
    const keep = question.choicesFrom.mode !== 'not_selected';
    return choicesFor(def, source, answers).filter(choice => picked.has(choice.code) === keep);
  }
  return allChoices(def, question).filter(choice => !choice.hidden).map(({ code, label }) => ({ code, label }));
}

const labelOf = (def, question, code) => allChoices(def, question).find(choice => choice.code === code)?.label ?? String(code);

function answerText(def, question, value) {
  if (!question || !isAnswered(value) || question.type === 'grid') return '';
  return CHOICE_TYPES.has(question.type) ? [value].flat().map(code => labelOf(def, question, code)).join(', ') : String(value);
}

// Question text with each {{qN}} replaced by the label of that earlier answer.
export function textFor(def, question, answers = {}) {
  return String(question?.text ?? '').replace(PIPE_PATTERN, (_, id) => answerText(def, byId(def, id), answers[id]));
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
    case 'any_of': return given.some(item => wanted.includes(item));
    case 'none_of': return !given.some(item => wanted.includes(item));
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
  const row = cond?.row !== undefined ? question?.rows?.find(item => item.id === cond.row) : null;
  const subject = row ? `${cond.question} ${row.label}` : cond?.question;
  const name = code => (CHOICE_TYPES.has(question?.type) ? labelOf(def, question, code) : String(code));
  const list = [cond?.value].flat().map(name).join(', ');
  switch (cond?.op) {
    case 'answered': return `${subject} is answered`;
    case 'not_answered': return `${subject} is not answered`;
    case 'is': return `${subject} is ${name(cond.value)}`;
    case 'is_not': return `${subject} is not ${name(cond.value)}`;
    case 'any_of': return question?.type === 'multi' ? `${subject} includes any of ${list}` : `${subject} is one of ${list}`;
    case 'none_of': return question?.type === 'multi' ? `${subject} includes none of ${list}` : `${subject} is none of ${list}`;
    case 'includes': return `${subject} includes ${name(cond.value)}`;
    case 'excludes': return `${subject} does not include ${name(cond.value)}`;
    case 'count_gte': return `${subject} has at least ${cond.value} answers`;
    case 'gte': return `${subject} is at least ${cond.value}`;
    case 'lte': return `${subject} is at most ${cond.value}`;
    case 'between': return `${subject} is between ${[cond.value].flat()[0]} and ${[cond.value].flat()[1]}`;
    default: return `${subject} meets an unknown condition`;
  }
}

// Why a question is not asked, given the answers before it, or null when it is asked.
function hiddenBy(def, question, answers) {
  for (const rule of rulesOf(def)) {
    if (rule.kind === 'display' && rule.target === question.id && !evaluate(rule.when, answers)) {
      return { kind: 'display', ruleId: rule.id, text: `Hidden by ${rule.id}: shown only when ${describe(def, rule.when)}` };
    }
  }
  if (question.choicesFrom && !choicesFor(def, question, answers).length) {
    return { kind: 'pipe', text: `Hidden: no choices to carry from ${question.choicesFrom.question}` };
  }
  return null;
}

export const isShown = (def, questionId, answers = {}) => {
  const question = byId(def, questionId);
  return Boolean(question) && !hiddenBy(def, question, answers);
};

function jumpAfter(def, questionId, answers) {
  for (const rule of rulesOf(def)) {
    if (rule.after !== questionId) continue;
    if (rule.kind === 'skip' && evaluate(rule.when, answers)) return { to: rule.to, rule };
    if (rule.kind === 'branch' && Array.isArray(rule.branches)) {
      const path = rule.branches.find(item => evaluate(item?.when, answers));
      if (path) return { to: path.to, rule };
    }
  }
  return null;
}

// A full quota stops the interview once every question its condition uses has been passed.
function fullQuota(def, answers, quotaCounts, index) {
  if (!quotaCounts) return null;
  for (const quota of quotasOf(def)) {
    const count = Number(quotaCounts[quota.id] ?? 0);
    if (count < quota.target) continue;
    const known = conditionQuestions(quota.when).every(id => indexOf(def, id) !== -1 && indexOf(def, id) <= index);
    if (known && evaluate(quota.when, answers)) return { quota, count };
  }
  return null;
}

// Walks the survey from the start. Only answers to questions on the path count, so an answer left behind after the
// interviewer went back and changed an earlier one can never steer the flow.
function walk(def, answers = {}, quotaCounts) {
  const questions = questionsOf(def);
  const path = [];
  const seen = {};
  const skippedBy = new Map();
  let index = 0;
  while (index < questions.length) {
    const question = questions[index];
    if (!hiddenBy(def, question, seen)) {
      path.push(question.id);
      if (Object.hasOwn(answers, question.id)) seen[question.id] = answers[question.id];
      const full = fullQuota(def, seen, quotaCounts, index);
      if (full) return { path, seen, skippedBy, end: OVER_QUOTA, stopIndex: index, ...full };
      const jump = jumpAfter(def, question.id, seen);
      const to = jump && (jump.to === END ? questions.length : indexOf(def, jump.to));
      if (jump && to > index) {
        for (let skipped = index + 1; skipped < to; skipped += 1) skippedBy.set(questions[skipped].id, jump.rule);
        index = to;
        continue;
      }
    }
    index += 1;
  }
  return { path, seen, skippedBy, end: END };
}

export function pathFor(def, answers = {}, { quotaCounts } = {}) {
  const run = walk(def, answers, quotaCounts);
  return { path: run.path, end: run.end };
}

// The answers that still count after earlier answers changed. The tablet and web link save these.
export const pruneAnswers = (def, answers = {}) => walk(def, answers).seen;

// The next question id after `currentId` (null for the first), or END, or OVER_QUOTA when `quotaCounts` shows a
// full quota this interview matches.
export function nextQuestion(def, answers = {}, currentId = null, { quotaCounts } = {}) {
  const run = walk(def, answers, quotaCounts);
  if (currentId === null || currentId === undefined) return run.path[0] ?? run.end;
  const position = run.path.indexOf(currentId);
  if (position !== -1) return run.path[position + 1] ?? run.end;
  const index = indexOf(def, currentId);
  if (index === -1) throw new Error(`${currentId} is not a question in this survey.`);
  return run.path.find(id => indexOf(def, id) > index) ?? run.end;
}

export const quotaMatches = (def, answers = {}) => {
  const asked = pruneAnswers(def, answers);
  return quotasOf(def).filter(quota => evaluate(quota.when, asked)).map(quota => quota.id);
};

function shownReason(def, question, answers) {
  const rule = rulesOf(def).find(item => item.kind === 'display' && item.target === question.id);
  if (rule) return { kind: 'display', ruleId: rule.id, text: `Shown by ${rule.id}: ${describe(def, rule.when)}` };
  if (question.choicesFrom) {
    const labels = choicesFor(def, question, answers).map(choice => choice.label).join(', ');
    return { kind: 'pipe', text: `Choices from ${question.choicesFrom.question}: ${labels}` };
  }
  const pipes = [...String(question.text ?? '').matchAll(PIPE_PATTERN)].map(([, id]) => `${id}: ${answerText(def, byId(def, id), answers[id]) || '(no answer)'}`);
  if (pipes.length) return { kind: 'pipe', text: `Piped from ${pipes.join('; ')}` };
  return {};
}

// One entry per question for the builder's test-mode "why" panel, built from the same walk as nextQuestion.
export function explainFlow(def, answers = {}, quotaCounts) {
  const run = walk(def, answers, quotaCounts);
  const asked = new Set(run.path);
  return questionsOf(def).map((question, index) => {
    const entry = { questionId: question.id, shown: asked.has(question.id) };
    if (entry.shown) return { ...entry, ...shownReason(def, question, run.seen) };
    if (run.end === OVER_QUOTA && index > run.stopIndex) {
      return { ...entry, kind: 'quota', ruleId: run.quota.id, text: `Over quota ${run.quota.id} (${run.count} of ${run.quota.target})` };
    }
    const rule = run.skippedBy.get(question.id);
    if (rule) return { ...entry, kind: 'skip', ruleId: rule.id, text: `Skipped by ${rule.id} after ${rule.after}` };
    return { ...entry, ...hiddenBy(def, question, run.seen) };
  });
}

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
    const rows = (question.rows ?? []).map(row => row.id);
    if (!isObject(value)) return 'the answer must give a point on the scale for each row.';
    for (const [row, point] of Object.entries(value)) {
      if (!rows.includes(row)) return `${row} is not a row of this grid.`;
      if (!Number.isInteger(point) || point < min || point > max) return `the answer for ${row} must be a whole number from ${min} to ${max}.`;
    }
    return question.required && rows.some(row => !isAnswered(value[row])) ? 'answer every row.' : null;
  }
  if (SCALE_TYPES.has(type) || type === 'nps') {
    const { min, max } = scaleFor(question);
    return Number.isInteger(value) && value >= min && value <= max ? null : `the answer must be a whole number from ${min} to ${max}.`;
  }
  if (type === 'numeric') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 'the answer must be a number.';
    if (question.min !== undefined && value < question.min) return `the answer must be at least ${question.min}.`;
    if (question.max !== undefined && value > question.max) return `the answer must be at most ${question.max}.`;
    return null;
  }
  if (typeof value !== 'string') return 'the answer must be text.';
  return value.length > TEXT_LIMITS[type] ? `the answer must be ${TEXT_LIMITS[type]} characters or fewer.` : null;
}

// Plain-English problems with a submitted interview. The server runs this on every sync and web submission.
export function checkAnswers(def, answers) {
  if (!isObject(answers)) return ['The answers are missing.'];
  const run = walk(def, answers);
  const asked = new Set(run.path);
  const errors = [];
  for (const [id, value] of Object.entries(answers)) {
    if (!byId(def, id)) errors.push(`${id} is not a question in this survey.`);
    else if (!asked.has(id) && isAnswered(value)) errors.push(`${id} has an answer but was not asked.`);
  }
  for (const id of run.path) {
    const question = byId(def, id);
    if (!isAnswered(answers[id])) {
      if (question.required && question.type !== 'info') errors.push(`${id} is required.`);
      continue;
    }
    const problem = answerProblem(def, question, answers[id], run.seen);
    if (problem) errors.push(`${id}: ${problem}`);
  }
  return errors;
}

function scaleErrors(question, name) {
  if (question.type === 'nps') return question.scale === undefined ? [] : [`${name} is NPS, which is always 0 to 10, so it takes no scale.`];
  const { scale } = question;
  if (scale === undefined || scale === 'standard') return [];
  if (!isObject(scale)) return [`${name} needs a scale with min, max and two end labels, or "standard".`];
  const errors = [];
  if (!Number.isInteger(scale.min) || !Number.isInteger(scale.max) || scale.min >= scale.max) {
    errors.push(`${name} needs a scale whose min and max are whole numbers, with min below max.`);
  } else if (scale.max - scale.min + 1 > MAX_SCALE_POINTS) {
    errors.push(`${name} has more than ${MAX_SCALE_POINTS} points on its scale.`);
  }
  if (!Array.isArray(scale.labels) || scale.labels.length !== 2 || !scale.labels.every(nonEmpty)) {
    errors.push(`${name} needs a label for each end of its scale.`);
  }
  return errors;
}

function shapeErrors(def, question, index, name) {
  const { type } = question;
  const errors = [];
  if (CHOICE_TYPES.has(type) && question.choicesFrom) {
    const { question: sourceId, mode } = isObject(question.choicesFrom) ? question.choicesFrom : {};
    const source = byId(def, sourceId);
    if (!source) errors.push(`${name} carries choices from ${sourceId ?? 'a question'} that is not in the survey.`);
    else if (indexOf(def, sourceId) >= index) errors.push(`${name} carries choices from ${sourceId}, which is not asked before it.`);
    else if (!SOURCE_TYPES.has(source.type)) errors.push(`${name} can carry choices only from a single, multi or dropdown question.`);
    if (!['selected', 'not_selected'].includes(mode)) errors.push(`${name} must carry the "selected" or "not_selected" choices.`);
    if (question.choices !== undefined) errors.push(`${name} carries its choices forward, so it cannot also list its own.`);
  } else if (CHOICE_TYPES.has(type)) {
    const choices = Array.isArray(question.choices) ? question.choices : [];
    if (!choices.length) errors.push(`${name} needs at least one choice.`);
    const codes = new Set();
    choices.forEach((choice, position) => {
      if (!isObject(choice) || !Number.isInteger(choice.code)) errors.push(`${name} choice ${position + 1} needs a whole-number code.`);
      else if (codes.has(choice.code)) errors.push(`${name} uses code ${choice.code} for more than one choice.`);
      else codes.add(choice.code);
      if (!nonEmpty(choice?.label)) errors.push(`${name} choice ${position + 1} needs a label.`);
    });
    if (choices.length && choices.every(choice => choice?.hidden)) errors.push(`${name} has every choice hidden.`);
  }
  if (type === 'grid') {
    const rows = Array.isArray(question.rows) ? question.rows : [];
    if (!rows.length) errors.push(`${name} needs at least one row.`);
    const ids = new Set();
    rows.forEach((row, position) => {
      if (!isObject(row) || !ROW_PATTERN.test(row.id ?? '')) errors.push(`${name} row ${position + 1} needs an id of letters, numbers or _.`);
      else if (ids.has(row.id)) errors.push(`${name} uses row id ${row.id} more than once.`);
      else ids.add(row.id);
      if (!nonEmpty(row?.label)) errors.push(`${name} row ${position + 1} needs a label.`);
    });
  }
  if (SCALE_TYPES.has(type) || type === 'nps') errors.push(...scaleErrors(question, name));
  if (type === 'numeric') {
    const bad = ['min', 'max'].some(key => question[key] !== undefined && !Number.isFinite(question[key]));
    if (bad || (question.min !== undefined && question.max !== undefined && question.min > question.max)) {
      errors.push(`${name} needs a min and max that are numbers, with min not above max.`);
    }
  }
  for (const [, id] of String(question.text ?? '').matchAll(PIPE_PATTERN)) {
    const source = byId(def, id);
    if (!source) errors.push(`${name} writes in {{${id}}}, which is not in the survey.`);
    else if (indexOf(def, id) >= index) errors.push(`${name} writes in {{${id}}}, which is not asked before it.`);
    else if (['grid', 'info'].includes(source.type)) errors.push(`${name} cannot write in {{${id}}}, a ${source.type} question.`);
  }
  return errors;
}

function conditionKind(question, cond) {
  if (question.type === 'grid') return cond.row === undefined ? 'text' : 'number';
  if (question.type === 'multi') return 'multi';
  if (CHOICE_TYPES.has(question.type)) return 'choice';
  if (SCALE_TYPES.has(question.type) || ['nps', 'numeric'].includes(question.type)) return 'number';
  return 'text';
}

// `limit`: a condition may use only questions before this index (null: any question).
function conditionErrors(def, cond, limit, where) {
  if (!isObject(cond)) return [`${where} needs a condition.`];
  if (cond.all !== undefined || cond.any !== undefined) {
    const group = cond.all ?? cond.any;
    if (!Array.isArray(group) || !group.length) return [`${where} has an empty "all" or "any" group.`];
    return group.flatMap(item => conditionErrors(def, item, limit, where));
  }
  const question = byId(def, cond.question);
  if (!question) return [`${where} uses ${cond.question ?? 'a question'}, which is not in the survey.`];
  if (limit !== null && indexOf(def, question.id) >= limit) return [`${where} uses ${question.id}, which is not asked before it.`];
  if (question.type === 'info') return [`${where} uses ${question.id}, which is information only and has no answer.`];
  if (cond.row !== undefined && question.type !== 'grid') return [`${where} names a row, but ${question.id} is not a grid.`];
  if (cond.row !== undefined && !(question.rows ?? []).some(row => row?.id === cond.row)) return [`${where} uses row ${cond.row}, which ${question.id} does not have.`];
  const kind = conditionKind(question, cond);
  if (!OPS[kind].includes(cond.op)) return [`${where} cannot use "${cond.op}" on ${question.id}.`];
  const codes = CHOICE_TYPES.has(question.type) ? allChoices(def, question).map(choice => choice.code) : null;
  const valid = value => (codes ? codes.includes(value) : typeof value === 'number' && Number.isFinite(value));
  const bad = `${where} has a value that ${question.id} cannot have.`;
  switch (cond.op) {
    case 'answered':
    case 'not_answered': return [];
    case 'any_of':
    case 'none_of': return Array.isArray(cond.value) && cond.value.length && cond.value.every(valid) ? [] : [bad];
    case 'count_gte': return Number.isInteger(cond.value) && cond.value > 0 ? [] : [`${where} needs a count of 1 or more.`];
    case 'between': return Array.isArray(cond.value) && cond.value.length === 2 && cond.value.every(valid) && cond.value[0] <= cond.value[1] ? [] : [bad];
    default: return valid(cond.value) ? [] : [bad];
  }
}

function ruleErrors(def, rule, position, ids) {
  const name = nonEmpty(rule?.id) ? rule.id : `Rule ${position + 1}`;
  if (!isObject(rule)) return [`Rule ${position + 1} is empty.`];
  const errors = [];
  if (!nonEmpty(rule.id)) errors.push(`${name} needs an id.`);
  else if (ids.has(rule.id)) errors.push(`${rule.id} is used by more than one rule or quota.`);
  ids.add(rule.id);
  if (!RULE_KINDS.includes(rule.kind)) return [...errors, `${name} must be a display, skip or branch rule.`];
  if (rule.kind === 'display') {
    const index = indexOf(def, rule.target);
    if (index === -1) return [...errors, `${name} shows ${rule.target ?? 'a question'}, which is not in the survey.`];
    return [...errors, ...conditionErrors(def, rule.when, index, name)];
  }
  const after = indexOf(def, rule.after);
  if (after === -1) return [...errors, `${name} runs after ${rule.after ?? 'a question'}, which is not in the survey.`];
  const paths = rule.kind === 'skip' ? [rule] : rule.branches;
  if (!Array.isArray(paths) || !paths.length) return [...errors, `${name} needs at least one branch.`];
  for (const path of paths) {
    if (path?.to !== END) {
      const to = indexOf(def, path?.to);
      if (to === -1) errors.push(`${name} jumps to ${path?.to ?? 'a question'}, which is not in the survey.`);
      else if (to <= after) errors.push(`${name} jumps back from ${rule.after} to ${path.to}. Rules can only jump forward.`);
    }
    errors.push(...conditionErrors(def, path?.when, after + 1, name));
  }
  return errors;
}

// Plain-English problems with a definition. Launch refuses a definition with any; the builder shows them as you edit.
export function validateDefinition(def) {
  if (!isObject(def)) return ['The survey definition is missing.'];
  const errors = [];
  if (!Array.isArray(def.questions) || !def.questions.length) errors.push('Add at least one question.');
  const questionIds = new Set();
  (Array.isArray(def.questions) ? def.questions : []).forEach((question, index) => {
    if (!isObject(question)) return errors.push(`Question ${index + 1} is empty.`);
    const name = nonEmpty(question.id) ? question.id : `Question ${index + 1}`;
    if (!ID_PATTERN.test(question.id ?? '')) errors.push(`${name} needs an id that starts with a letter and has only letters, numbers and _ (64 at most).`);
    else if (questionIds.has(question.id)) errors.push(`${question.id} is used by more than one question.`);
    questionIds.add(question.id);
    if (!QUESTION_TYPES.includes(question.type)) return errors.push(`${name} has an unknown type "${question.type}".`);
    if (!nonEmpty(question.text)) errors.push(`${name} needs question text.`);
    if (question.type === 'info' && question.required) errors.push(`${name} is information only, so it cannot be required.`);
    errors.push(...shapeErrors(def, question, index, name));
  });
  if (!isObject(def.consent) || !nonEmpty(def.consent.text)) errors.push('Add the consent text people see before they start.');
  if (isObject(def.consent) && typeof def.consent.gps !== 'boolean') errors.push('Say whether consent covers recording location (gps true or false).');
  const ids = new Set();
  if (def.rules !== undefined && !Array.isArray(def.rules)) errors.push('Rules must be a list.');
  (Array.isArray(def.rules) ? def.rules : []).forEach((rule, position) => errors.push(...ruleErrors(def, rule, position, ids)));
  if (def.quotas !== undefined && !Array.isArray(def.quotas)) errors.push('Quotas must be a list.');
  (Array.isArray(def.quotas) ? def.quotas : []).forEach((quota, position) => {
    if (!isObject(quota)) return errors.push(`Quota ${position + 1} is empty.`);
    const name = nonEmpty(quota.id) ? quota.id : `Quota ${position + 1}`;
    if (!nonEmpty(quota.id)) errors.push(`${name} needs an id.`);
    else if (ids.has(quota.id)) errors.push(`${quota.id} is used by more than one rule or quota.`);
    ids.add(quota.id);
    if (!nonEmpty(quota.label)) errors.push(`${name} needs a label.`);
    if (!Number.isInteger(quota.target) || quota.target < 1) errors.push(`${name} needs a target of 1 or more.`);
    errors.push(...conditionErrors(def, quota.when, null, name));
  });
  return errors;
}
