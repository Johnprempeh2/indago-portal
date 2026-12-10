// Editing a survey draft in the builder. Every function returns a new definition and leaves the old one alone,
// so React sees each change. The rules of a good definition live in logic.mjs `validate`; this file only makes
// edits and says which edits a launched version forbids (removing a question, a choice code or a grid row,
// or changing a question's type), so the builder can switch those controls off instead of failing at launch.
import { choicesOf, operatorsFor, scaleFor } from './logic.mjs';

export const TYPE_LABELS = {
  single: 'Single choice',
  multi: 'Multiple choice',
  dropdown: 'Dropdown',
  grid: 'Grid',
  scale: 'Rating scale',
  nps: 'NPS (0 to 10)',
  csat: 'Satisfaction (CSAT)',
  ces: 'Effort (CES)',
  loyalty: 'Loyalty',
  numeric: 'Number',
  text: 'Short text',
  comment: 'Long text',
  info: 'Information only',
};

export const CHOICE_TYPES = ['single', 'multi', 'dropdown'];
export const CUSTOM_SCALE_TYPES = ['scale', 'csat', 'ces', 'loyalty', 'grid'];

const list = value => (Array.isArray(value) ? value : []);
const questions = def => list(def?.questions);

export function nextQuestionId(def) {
  const used = new Set(questions(def).map(q => q.id));
  let n = questions(def).length + 1;
  while (used.has(`q${n}`)) n += 1;
  return `q${n}`;
}

export const nextCode = choices => Math.max(0, ...list(choices).map(c => (Number.isInteger(c?.code) ? c.code : 0))) + 1;

export function nextRowId(rows) {
  const used = new Set(list(rows).map(r => r?.id));
  let n = list(rows).length + 1;
  while (used.has(`r${n}`)) n += 1;
  return `r${n}`;
}

export function newQuestion(def, type) {
  const question = { id: nextQuestionId(def), type, text: '' };
  if (type !== 'info') question.required = true;
  if (CHOICE_TYPES.includes(type)) question.choices = [{ code: 1, label: '' }, { code: 2, label: '' }];
  if (type === 'grid') question.rows = [{ id: 'r1', label: '' }];
  return question;
}

const withQuestions = (def, next) => ({ ...def, questions: next });

// Inserts after `after` (an index), or at the end. Returns { def, index } so the builder can select it.
export function addQuestion(def, type, after = null) {
  const all = [...questions(def)];
  const index = after === null || after < 0 || after >= all.length ? all.length : after + 1;
  all.splice(index, 0, newQuestion(def, type));
  return { def: withQuestions(def, all), index };
}

export function updateQuestion(def, index, patch) {
  return withQuestions(def, questions(def).map((q, i) => (i === index ? { ...q, ...patch } : q)));
}

export function moveQuestion(def, index, delta) {
  const all = [...questions(def)];
  const to = index + delta;
  if (to < 0 || to >= all.length) return def;
  [all[index], all[to]] = [all[to], all[index]];
  return withQuestions(def, all);
}

export const removeQuestion = (def, index) => withQuestions(def, questions(def).filter((_, i) => i !== index));

// Changing type keeps the id, text and required flag, and the choices or rows when the new type uses them.
export function changeType(question, type) {
  const next = { id: question.id, type, text: question.text ?? '' };
  if (type !== 'info') next.required = question.required ?? true;
  if (CHOICE_TYPES.includes(type)) {
    if (question.carryForward && CHOICE_TYPES.includes(question.type)) next.carryForward = question.carryForward;
    else next.choices = list(question.choices).length ? question.choices : [{ code: 1, label: '' }, { code: 2, label: '' }];
  }
  if (type === 'grid') next.rows = list(question.rows).length ? question.rows : [{ id: 'r1', label: '' }];
  if (CUSTOM_SCALE_TYPES.includes(type) && CUSTOM_SCALE_TYPES.includes(question.type) && question.scale !== undefined) next.scale = question.scale;
  return next;
}

// Questions that can feed carry forward into the question at `index`: earlier single or multi questions.
export const carrySources = (def, index) => questions(def).slice(0, Math.max(0, index)).filter(q => ['single', 'multi'].includes(q.type));

// What the newest launched version fixes in place.
export function lockedFacts(locked) {
  const ids = new Map();
  for (const q of questions(locked)) {
    ids.set(q.id, {
      codes: new Set(q.carryForward ? [] : list(q.choices).map(c => c?.code)),
      rows: new Set(list(q.rows).map(r => r?.id)),
    });
  }
  return {
    has: id => ids.has(id),
    codeLocked: (id, code) => Boolean(ids.get(id)?.codes.has(code)),
    rowLocked: (id, rowId) => Boolean(ids.get(id)?.rows.has(rowId)),
  };
}

// Sorts `validate` problems by where the builder shows them: per question index, per rule, quota or loop
// (keyed "rules[0]"), consent, or the rest.
export function placeProblems(problems) {
  const byQuestion = new Map();
  const byItem = new Map();
  const consent = [];
  const other = [];
  const push = (map, key, problem) => { if (!map.has(key)) map.set(key, []); map.get(key).push(problem); };
  for (const problem of list(problems)) {
    const path = problem.path ?? '';
    const question = /^questions\[(\d+)\]/.exec(path);
    const item = /^(rules|quotas|loops)\[\d+\]/.exec(path);
    if (question) push(byQuestion, Number(question[1]), problem);
    else if (item) push(byItem, item[0], problem);
    else if (path.startsWith('consent')) consent.push(problem);
    else other.push(problem);
  }
  return { byQuestion, byItem, consent, other };
}

export const countErrors = problems => list(problems).filter(p => p.severity === 'error').length;

// Key order does not count: the database may store a definition's keys in another order.
const canonical = value => (Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
    : JSON.stringify(value));
export const sameDefinition = (a, b) => Boolean(a) && Boolean(b) && canonical(a) === canonical(b);

// Rules, quotas and loops. Their ids share one upper-case series per kind (R1, Q1, L1), unique across all three.
export const LOGIC_PREFIX = { rules: 'R', quotas: 'Q', loops: 'L' };

export function nextBlockId(def, prefix) {
  const used = new Set(['rules', 'quotas', 'loops'].flatMap(key => list(def?.[key]).map(item => item?.id)));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}

export const OP_LABELS = {
  answered: 'is answered', not_answered: 'is not answered', is: 'is', is_not: 'is not', any_of: 'is one of', none_of: 'is none of',
  includes: 'includes', excludes: 'does not include', count_gte: 'has at least this many answers', gte: 'is at least', lte: 'is at most',
  between: 'is between',
};

// What a condition's value looks like for each operator.
export function valueShape(op) {
  if (op === 'answered' || op === 'not_answered') return 'none';
  if (op === 'any_of' || op === 'none_of') return 'many';
  if (op === 'between') return 'range';
  return op === 'count_gte' ? 'count' : 'one';
}

const byId = (def, id) => questions(def).find(q => q.id === id);
export const answerable = def => questions(def).filter(q => q.type !== 'info');
// Questions a condition may use: answerable ones before `limit` (an index; null for any), plus `keep` so a value
// already chosen still shows when it is out of place (validate says why).
export function conditionSources(def, limit, keep) {
  return answerable(def).filter(q => q.id === keep || limit === null || questions(def).indexOf(q) < limit);
}

// The first value that makes sense for a question and operator: its first code, or the low end of its scale.
export function defaultValue(def, question, op) {
  const shape = valueShape(op);
  if (shape === 'none') return undefined;
  if (shape === 'count') return 1;
  if (CHOICE_TYPES.includes(question?.type)) {
    const first = choicesOf(def, question.id)[0]?.code;
    if (first === undefined) return undefined;
    return shape === 'many' ? [first] : first;
  }
  const scale = scaleFor(question);
  const low = (scale && Number.isInteger(scale.min) ? scale.min : question?.min) ?? 0;
  const high = (scale && Number.isInteger(scale.max) ? scale.max : question?.max) ?? low + 1;
  if (shape === 'range') return [low, high];
  return shape === 'many' ? [low] : low;
}

const withValue = (clause, value) => {
  const { value: _, ...rest } = clause;
  return value === undefined ? rest : { ...rest, value };
};

// A new condition on a question (the first answerable one if none is named), with its first operator and value.
export function newClause(def, questionId) {
  const question = byId(def, questionId) ?? answerable(def)[0];
  if (!question) return { question: '', op: 'answered' };
  const row = question.type === 'grid' ? list(question.rows)[0]?.id : undefined;
  const ops = operatorsFor(question, row);
  const op = ['is', 'includes', 'gte', 'answered'].find(item => ops.includes(item)) ?? ops[0];
  const clause = { question: question.id, ...(row !== undefined ? { row } : {}), op };
  return withValue(clause, defaultValue(def, question, op));
}

// Changing the operator keeps the value when it still fits, and otherwise starts from the default.
export function changeOp(def, clause, op) {
  const keep = valueShape(op) === valueShape(clause.op) && valueShape(op) !== 'none';
  return withValue({ ...clause, op }, keep ? clause.value : defaultValue(def, byId(def, clause.question), op));
}

const isSimple = cond => Boolean(cond) && typeof cond === 'object' && !Array.isArray(cond) && cond.all === undefined && cond.any === undefined;

// A condition as the editor shows it: one list of simple conditions joined by "all" or "any". Null when the
// condition has groups inside groups, which the editor keeps as they are.
export function clausesOf(cond) {
  if (cond === undefined || cond === null) return { join: 'all', clauses: [] };
  for (const join of ['all', 'any']) {
    if (Array.isArray(cond?.[join])) return cond[join].every(isSimple) ? { join, clauses: cond[join] } : null;
  }
  return isSimple(cond) ? { join: 'all', clauses: [cond] } : null;
}

export const conditionFrom = (join, clauses) => (clauses.length === 1 ? clauses[0] : { [join]: clauses });

// A new rule of each kind, placed on the survey's first questions so it starts close to valid.
export function newRule(def, kind, keep = {}) {
  const ids = questions(def).map(q => q.id);
  const id = keep.id ?? nextBlockId(def, 'R');
  if (kind === 'display') {
    const target = ids[1] ?? ids[0] ?? '';
    return { id, kind, target, when: keep.when ?? newClause(def, ids[0]) };
  }
  const after = ids[0] ?? '';
  const when = keep.when ?? newClause(def, after);
  if (kind === 'skip') return { id, kind, after, to: ids[2] ?? ids[1] ?? '', when };
  return { id, kind: 'end', after, status: 'screened_out', when };
}

export function newQuota(def) {
  const source = answerable(def).find(q => ['single', 'dropdown'].includes(q.type)) ?? answerable(def)[0];
  return { id: nextBlockId(def, 'Q'), label: '', onFull: 'end', when: newClause(def, source?.id) };
}

export function newLoop(def) {
  const over = questions(def).find(q => q.type === 'multi');
  const at = over ? questions(def).indexOf(over) : -1;
  const first = at === -1 ? undefined : questions(def)[at + 1];
  return { id: nextBlockId(def, 'L'), label: '', over: over?.id ?? '', questions: first ? [first.id] : [] };
}

export const setItem = (def, key, index, item) => ({ ...def, [key]: list(def?.[key]).map((old, i) => (i === index ? item : old)) });
export const addItem = (def, key, item) => ({ ...def, [key]: [...list(def?.[key]), item] });
export const removeItem = (def, key, index) => ({ ...def, [key]: list(def?.[key]).filter((_, i) => i !== index) });

// Adds or removes a question from a loop, keeping the loop's list in survey order.
export function toggleLoopQuestion(def, loop, questionId, on) {
  const chosen = new Set(list(loop.questions));
  if (on) chosen.add(questionId); else chosen.delete(questionId);
  return { ...loop, questions: questions(def).map(q => q.id).filter(id => chosen.has(id)) };
}
