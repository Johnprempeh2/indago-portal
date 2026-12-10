// Editing a survey draft in the builder. Every function returns a new definition and leaves the old one alone,
// so React sees each change. The rules of a good definition live in logic.mjs `validate`; this file only makes
// edits and says which edits a launched version forbids (removing a question, a choice code or a grid row,
// or changing a question's type), so the builder can switch those controls off instead of failing at launch.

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

// Sorts `validate` problems by where the builder shows them: per question index, consent, or the rest.
export function placeProblems(problems) {
  const byQuestion = new Map();
  const consent = [];
  const other = [];
  for (const problem of list(problems)) {
    const match = /^questions\[(\d+)\]/.exec(problem.path ?? '');
    if (match) {
      const index = Number(match[1]);
      if (!byQuestion.has(index)) byQuestion.set(index, []);
      byQuestion.get(index).push(problem);
    } else if ((problem.path ?? '').startsWith('consent')) consent.push(problem);
    else other.push(problem);
  }
  return { byQuestion, consent, other };
}

export const countErrors = problems => list(problems).filter(p => p.severity === 'error').length;

// Key order does not count: the database may store a definition's keys in another order.
const canonical = value => (Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
    : JSON.stringify(value));
export const sameDefinition = (a, b) => Boolean(a) && Boolean(b) && canonical(a) === canonical(b);
