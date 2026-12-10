// The builder's test mode: answer a survey as a respondent would, on the shared engine, without saving anything.
// A test is { answers, history, current, ended }. `history` is the steps already left, in order; `current` is the
// step on screen ({ questionId, iteration }, iteration being the loop code or null); `ended` is flow's result once
// the interview stops. Going back removes the answer of the step you leave, so `answers` always holds exactly the
// path taken, which is what a tablet sends and what `checkAnswers` expects.
import { choicesOf, explainFlow, flow, loopFor, scaleFor } from './logic.mjs';

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isEmpty = value => value === undefined || value === null || value === ''
  || (Array.isArray(value) && !value.length) || (isObject(value) && !Object.keys(value).length);
const loopOf = (def, step) => (step.iteration === null || step.iteration === undefined ? null : loopFor(def, step.questionId));
const optionsFrom = step => ({ from: step.questionId, ...(step.iteration === null ? {} : { iteration: step.iteration }) });
const stepOf = result => ({ questionId: result.next, iteration: result.iteration ?? null });

export function answerOf(def, answers, step) {
  const loop = loopOf(def, step);
  return loop ? answers?.[loop.id]?.[String(step.iteration)]?.[step.questionId] : answers?.[step.questionId];
}

// Sets (or, for an empty value, removes) one step's answer. Loop answers sit under the loop id and the code.
export function withAnswer(def, answers, step, value) {
  const loop = loopOf(def, step);
  if (!loop) {
    const { [step.questionId]: _, ...rest } = answers;
    return isEmpty(value) ? rest : { ...rest, [step.questionId]: value };
  }
  const code = String(step.iteration);
  const { [loop.id]: groups = {}, ...rest } = answers;
  const { [code]: group = {}, ...others } = groups;
  const { [step.questionId]: __, ...kept } = group;
  const nextGroup = isEmpty(value) ? kept : { ...kept, [step.questionId]: value };
  const nextGroups = Object.keys(nextGroup).length ? { ...others, [code]: nextGroup } : others;
  return Object.keys(nextGroups).length ? { ...rest, [loop.id]: nextGroups } : rest;
}

export function startTest(def, quotaCounts) {
  const result = flow(def, {}, quotaCounts);
  const going = result.status === 'in_progress';
  return { answers: {}, history: [], current: going ? stepOf(result) : null, ended: going ? null : result };
}

export function nextStep(def, test, quotaCounts) {
  const result = flow(def, test.answers, quotaCounts, optionsFrom(test.current));
  const history = [...test.history, test.current];
  if (result.status === 'in_progress') return { ...test, history, current: stepOf(result), ended: null };
  return { ...test, history, current: null, ended: result };
}

export function backStep(def, test) {
  if (!test.history.length) return test;
  const answers = test.current ? withAnswer(def, test.answers, test.current, undefined) : test.answers;
  return { answers, history: test.history.slice(0, -1), current: test.history.at(-1), ended: null };
}

// The "why" panel for where the test is now, from the same walk as the tablet's.
export function explainTest(def, test, quotaCounts) {
  const from = test.history.at(-1);
  return from ? explainFlow(def, test.answers, quotaCounts, optionsFrom(from)) : explainFlow(def, {}, quotaCounts);
}

// Why the respondent cannot move on yet, or null. The server's full check (`checkAnswers`) runs at the end.
export function answerIssue(question, value) {
  if (!question || question.type === 'info') return null;
  if (isEmpty(value)) return question.required ? 'This question needs an answer.' : null;
  if (question.type === 'grid' && question.required && (question.rows ?? []).some(row => isEmpty(value[row.id]))) return 'Answer every row.';
  if (question.type === 'numeric') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 'Enter a number.';
    if (question.min !== undefined && value < question.min) return `Enter ${question.min} or more.`;
    if (question.max !== undefined && value > question.max) return `Enter ${question.max} or less.`;
  }
  return null;
}

// An answer as text for the "why" panel: choice labels, grid rows, or the value itself.
export function answerText(def, question, value) {
  if (isEmpty(value) || !question) return '';
  if (question.type === 'grid') {
    return (question.rows ?? []).filter(row => !isEmpty(value[row.id])).map(row => `${row.label}: ${value[row.id]}`).join('; ');
  }
  if (['single', 'multi', 'dropdown'].includes(question.type)) {
    const labels = new Map(choicesOf(def, question.id).map(choice => [choice.code, choice.label]));
    return [value].flat().map(code => labels.get(code) ?? String(code)).join(', ');
  }
  return String(value);
}

// The label of a loop iteration, for example "Account opening" for code 2.
export function iterationName(def, step) {
  const loop = loopOf(def, step);
  return loop?.iterations.find(item => item.code === step.iteration)?.label ?? (loop ? String(step.iteration) : '');
}

// The points on a question's scale, low to high (empty for a question with no scale).
export function scalePoints(question) {
  const scale = scaleFor(question);
  if (!scale || !Number.isInteger(scale.min) || !Number.isInteger(scale.max) || scale.max < scale.min || scale.max - scale.min > 10) return [];
  return Array.from({ length: scale.max - scale.min + 1 }, (_, i) => scale.min + i);
}

export const END_LABELS = { complete: 'Complete', screened_out: 'Screened out', over_quota: 'Over quota' };
