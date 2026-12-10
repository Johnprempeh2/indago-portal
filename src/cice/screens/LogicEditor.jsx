// The builder's Logic tab: rules (display, skip, end), quotas and "repeat for each" loops. Each edit returns a new
// definition; the shared engine's `validate` says what is wrong with it, item by item.
import React, { useState } from 'react';
import { choicesOf, operatorsFor } from '../logic.mjs';
import {
  OP_LABELS, addItem, changeOp, clausesOf, conditionFrom, conditionSources, newClause, newLoop, newQuota, newRule, removeItem,
  setItem, toggleLoopQuestion, valueShape,
} from '../builder.mjs';
import { scalePoints } from '../testmode.mjs';

const RULE_KINDS = { display: 'Show a question only when', skip: 'Skip ahead when', end: 'End the interview when' };
const questionName = q => `${q.id}${q.text?.trim() ? `: ${q.text.trim().slice(0, 60)}` : ''}`;

export default function LogicEditor({ def, readOnly, placed, quotaCounts, onChange }) {
  const rules = def?.rules ?? [];
  const quotas = def?.quotas ?? [];
  const loops = def?.loops ?? [];
  const [ruleKind, setRuleKind] = useState('display');
  const edit = (key, index) => item => onChange(setItem(def, key, index, item));
  const remove = (key, index) => () => onChange(removeItem(def, key, index));
  const problemsOf = (key, index) => placed.byItem.get(`${key}[${index}]`) || [];
  const common = (key, index) => ({ cardId: `${key}-${index}`, def, readOnly, problems: problemsOf(key, index), onChange: edit(key, index), onRemove: remove(key, index) });

  return <>
    <section className="cice-panel" aria-labelledby="rules-title">
      <h2 id="rules-title" className="cice-panel__title">Rules <span className="cice-muted">{rules.length}</span></h2>
      <p className="cice-muted cice-logic__intro">Display rules hide a question unless their condition holds. Skip and end rules act after a question is answered, in list order.</p>
      {rules.map((rule, i) => <RuleCard key={i} rule={rule} {...common('rules', i)} />)}
      {!readOnly && <div className="cice-logic__add">
        <label className="cice-field">
          <span>New rule</span>
          <select value={ruleKind} onChange={event => setRuleKind(event.target.value)}>
            {Object.entries(RULE_KINDS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
          </select>
        </label>
        <button type="button" className="cice-btn cice-btn--quiet" onClick={() => onChange(addItem(def, 'rules', newRule(def, ruleKind)))}
          disabled={!def.questions?.length}>Add a rule</button>
      </div>}
    </section>

    <section className="cice-panel" aria-labelledby="quotas-title">
      <h2 id="quotas-title" className="cice-panel__title">Quotas <span className="cice-muted">{quotas.length}</span></h2>
      <p className="cice-muted cice-logic__intro">A quota counts finished interviews that meet its condition. When it is full it can end new interviews that meet it.</p>
      {quotas.map((quota, i) => <QuotaCard key={i} quota={quota} count={quotaCounts?.[quota.id]} {...common('quotas', i)} />)}
      {!readOnly && <div className="cice-logic__add">
        <button type="button" className="cice-btn cice-btn--quiet" onClick={() => onChange(addItem(def, 'quotas', newQuota(def)))}
          disabled={!def.questions?.length}>Add a quota</button>
      </div>}
    </section>

    <section className="cice-panel" aria-labelledby="loops-title">
      <h2 id="loops-title" className="cice-panel__title">Repeat for each <span className="cice-muted">{loops.length}</span></h2>
      <p className="cice-muted cice-logic__intro">A loop asks a block of questions once for each answer picked at an earlier multiple choice question. Write {'{{loop}}'} in a question to show which answer it is about.</p>
      {loops.map((loop, i) => <LoopCard key={i} loop={loop} {...common('loops', i)} />)}
      {!readOnly && <div className="cice-logic__add">
        <button type="button" className="cice-btn cice-btn--quiet" onClick={() => onChange(addItem(def, 'loops', newLoop(def)))}
          disabled={!def.questions?.some(q => q.type === 'multi')} title={def.questions?.some(q => q.type === 'multi') ? undefined : 'Add a multiple choice question first.'}>Add a loop</button>
      </div>}
    </section>
  </>;
}

function Card({ id, title, readOnly, problems, onRemove, children }) {
  const errors = problems.filter(p => p.severity === 'error').length;
  return <article className="cice-logic" aria-labelledby={`${id}-title`} data-invalid={errors > 0 || undefined}>
    <header className="cice-logic__head">
      <h3 id={`${id}-title`} className="cice-logic__title">{title}</h3>
      {errors > 0 && <span className="cice-badge" aria-label={`${errors} ${errors === 1 ? 'problem' : 'problems'}`}>{errors}</span>}
      {!readOnly && <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm cice-btn--danger cice-logic__remove" onClick={onRemove}>Remove</button>}
    </header>
    <fieldset className="cice-fieldset" disabled={readOnly}>{children}</fieldset>
    {problems.length > 0 && <ul className="cice-problem-list">{problems.map((p, i) => <li key={i} className={p.severity === 'error' ? 'cice-problem' : 'cice-warning'}>{p.message}</li>)}</ul>}
  </article>;
}

function IdField({ item, onChange }) {
  return <label className="cice-field cice-logic__id">
    <span>Id</span>
    <input className="cice-mono" value={item.id ?? ''} maxLength={24} onChange={event => onChange({ ...item, id: event.target.value.toUpperCase() })} />
  </label>;
}

function QuestionSelect({ label, value, options, onChange, blank = 'Pick a question' }) {
  const known = options.some(q => q.id === value);
  return <label className="cice-field">
    <span>{label}</span>
    <select value={value ?? ''} onChange={event => onChange(event.target.value)}>
      {!known && <option value={value ?? ''}>{value ? `${value} (not in the survey)` : blank}</option>}
      {options.map(q => <option key={q.id} value={q.id}>{questionName(q)}</option>)}
    </select>
  </label>;
}

function RuleCard({ cardId, rule, def, readOnly, problems, onChange, onRemove }) {
  const questions = def.questions ?? [];
  const index = id => questions.findIndex(q => q.id === id);
  const kind = ['display', 'skip', 'end'].includes(rule.kind) ? rule.kind : 'display';
  const limit = kind === 'display' ? index(rule.target) : index(rule.after) + 1;
  const title = kind === 'display' ? `${rule.id || 'Rule'}: show ${rule.target || '…'} only when`
    : kind === 'skip' ? `${rule.id || 'Rule'}: after ${rule.after || '…'}, jump to ${rule.to || '…'} when`
      : `${rule.id || 'Rule'}: after ${rule.after || '…'}, end as ${rule.status === 'complete' ? 'complete' : 'screened out'} when`;
  return <Card id={cardId} title={title} readOnly={readOnly} problems={problems} onRemove={onRemove}>
    <div className="cice-form__row cice-logic__row">
      <IdField item={rule} onChange={onChange} />
      <label className="cice-field">
        <span>Kind</span>
        <select value={kind} onChange={event => onChange(newRule(def, event.target.value, { id: rule.id, when: rule.when }))}>
          {Object.entries(RULE_KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </div>
    <div className="cice-form__row cice-logic__row">
      {kind === 'display'
        ? <QuestionSelect label="Question to show" value={rule.target} options={questions} onChange={target => onChange({ ...rule, target })} />
        : <QuestionSelect label="After this question" value={rule.after} options={questions} onChange={after => onChange({ ...rule, after })} />}
      {kind === 'skip' && <QuestionSelect label="Jump to" value={rule.to} options={questions.filter((_, i) => i > index(rule.after))}
        onChange={to => onChange({ ...rule, to })} />}
      {kind === 'end' && <label className="cice-field">
        <span>End the interview as</span>
        <select value={rule.status ?? ''} onChange={event => onChange({ ...rule, status: event.target.value })}>
          {!['complete', 'screened_out'].includes(rule.status) && <option value="">Pick one</option>}
          <option value="screened_out">Screened out</option>
          <option value="complete">Complete</option>
        </select>
      </label>}
    </div>
    <ConditionEditor def={def} cond={rule.when} limit={limit < 0 ? 0 : limit} name={rule.id || 'rule'} onChange={when => onChange({ ...rule, when })} />
  </Card>;
}

function QuotaCard({ cardId, quota, count, def, readOnly, problems, onChange, onRemove }) {
  const full = Number.isInteger(quota.target) && (count ?? 0) >= quota.target;
  return <Card id={cardId} title={`${quota.id || 'Quota'}: ${quota.label?.trim() || 'no label yet'}`} readOnly={readOnly} problems={problems} onRemove={onRemove}>
    <div className="cice-form__row cice-logic__row">
      <IdField item={quota} onChange={onChange} />
      <label className="cice-field">
        <span>Label</span>
        <input value={quota.label ?? ''} maxLength={120} onChange={event => onChange({ ...quota, label: event.target.value })} />
      </label>
    </div>
    <div className="cice-form__row cice-logic__row">
      <label className="cice-field">
        <span>Target (interviews)</span>
        <input type="number" min={1} value={quota.target ?? ''} onChange={event => {
          const { target: _, ...rest } = quota;
          onChange(event.target.value === '' ? rest : { ...rest, target: Number(event.target.value) });
        }} />
        <small className="cice-hint">Counted so far: {count ?? 0}{full ? ', full' : ''}.</small>
      </label>
      <label className="cice-field">
        <span>When it is full</span>
        <select value={quota.onFull ?? ''} onChange={event => onChange({ ...quota, onFull: event.target.value })}>
          {!['end', 'continue'].includes(quota.onFull) && <option value="">Pick one</option>}
          <option value="end">End new interviews that meet it (over quota)</option>
          <option value="continue">Keep interviewing; only count</option>
        </select>
      </label>
    </div>
    <ConditionEditor def={def} cond={quota.when} limit={null} name={quota.id || 'quota'} lead="Counts interviews where" onChange={when => onChange({ ...quota, when })} />
  </Card>;
}

function LoopCard({ cardId, loop, def, readOnly, problems, onChange, onRemove }) {
  const questions = def.questions ?? [];
  const at = questions.findIndex(q => q.id === loop.over);
  const after = at === -1 ? [] : questions.slice(at + 1);
  const choices = choicesOf(def, loop.over);
  const limited = Array.isArray(loop.codes);
  return <Card id={cardId} title={`${loop.id || 'Loop'}: ${loop.label?.trim() || 'no label yet'}`} readOnly={readOnly} problems={problems} onRemove={onRemove}>
    <div className="cice-form__row cice-logic__row">
      <IdField item={loop} onChange={onChange} />
      <label className="cice-field">
        <span>Label</span>
        <input value={loop.label ?? ''} maxLength={120} onChange={event => onChange({ ...loop, label: event.target.value })} />
      </label>
    </div>
    <QuestionSelect label="Repeat for each answer picked at" value={loop.over} options={questions.filter(q => q.type === 'multi')}
      onChange={over => { const { codes, ...rest } = loop; onChange({ ...rest, over }); }} />
    <fieldset className="cice-checks">
      <legend>Questions to repeat (they must sit together)</legend>
      {after.length ? after.map(q => <label key={q.id} className="cice-check">
        <input type="checkbox" checked={(loop.questions ?? []).includes(q.id)} onChange={event => onChange(toggleLoopQuestion(def, loop, q.id, event.target.checked))} />
        <span><span className="cice-mono">{q.id}</span> {q.text?.trim() || ''}</span>
      </label>) : <p className="cice-muted">Pick a multiple choice question first; the questions after it are listed here.</p>}
    </fieldset>
    {choices.length > 0 && <fieldset className="cice-checks">
      <legend>Answers to repeat for</legend>
      <label className="cice-check">
        <input type="checkbox" checked={!limited} onChange={event => {
          const { codes, ...rest } = loop;
          onChange(event.target.checked ? rest : { ...rest, codes: choices.map(c => c.code) });
        }} />
        <span>Every answer picked</span>
      </label>
      {limited && choices.map(choice => <label key={choice.code} className="cice-check cice-check--inset">
        <input type="checkbox" checked={loop.codes.includes(choice.code)} onChange={event => onChange({
          ...loop, codes: choices.map(c => c.code).filter(code => (code === choice.code ? event.target.checked : loop.codes.includes(code))),
        })} />
        <span>{choice.label || `Code ${choice.code}`} <span className="cice-mono cice-muted">{choice.code}</span></span>
      </label>)}
    </fieldset>}
  </Card>;
}

// One list of conditions joined by "all" or "any". A condition with groups inside groups is kept as it is.
function ConditionEditor({ def, cond, limit, name, lead = 'When', onChange }) {
  const read = clausesOf(cond);
  if (!read) {
    return <div className="cice-subsection">
      <p className="cice-label">{lead}</p>
      <p className="cice-muted">This condition has groups inside groups. The builder keeps it as it is.</p>
      <pre className="cice-mono cice-logic__raw">{JSON.stringify(cond, null, 2)}</pre>
    </div>;
  }
  const { join, clauses } = read;
  const set = next => onChange(conditionFrom(join, next));
  const first = conditionSources(def, limit, null)[0]?.id;
  return <div className="cice-subsection cice-condition">
    <div className="cice-condition__lead">
      <p className="cice-label">{lead}</p>
      {clauses.length > 1 && <label className="cice-inline-field">
        <span className="cice-visually-hidden">How the conditions combine for {name}</span>
        <select value={join} onChange={event => onChange(conditionFrom(event.target.value, clauses))}>
          <option value="all">all of these hold</option>
          <option value="any">any of these holds</option>
        </select>
      </label>}
    </div>
    {clauses.length === 0 && <p className="cice-muted">No condition yet.</p>}
    {clauses.map((clause, i) => <Clause key={i} def={def} clause={clause} limit={limit} label={`${name} condition ${i + 1}`}
      onChange={next => set(clauses.map((c, n) => (n === i ? next : c)))}
      onRemove={clauses.length > 1 ? () => set(clauses.filter((_, n) => n !== i)) : null} />)}
    <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm cice-condition__add" disabled={!first}
      onClick={() => set([...clauses, newClause(def, first)])}>{clauses.length ? 'Add another condition' : 'Add a condition'}</button>
  </div>;
}

function Clause({ def, clause, limit, label, onChange, onRemove }) {
  const question = (def.questions ?? []).find(q => q.id === clause.question);
  const sources = conditionSources(def, limit, clause.question);
  const ops = operatorsFor(question, clause.row);
  const shape = valueShape(clause.op);
  return <div className="cice-clause" role="group" aria-label={label}>
    <select aria-label={`${label}: question`} value={clause.question ?? ''} onChange={event => onChange(newClause(def, event.target.value))}>
      {!question && <option value={clause.question ?? ''}>{clause.question ? `${clause.question} (not in the survey)` : 'Pick a question'}</option>}
      {sources.map(q => <option key={q.id} value={q.id}>{questionName(q)}</option>)}
    </select>
    {question?.type === 'grid' && <select aria-label={`${label}: row`} value={clause.row ?? ''} onChange={event => {
      const { row, ...rest } = clause;
      const next = event.target.value === '' ? rest : { ...rest, row: event.target.value };
      onChange(changeOp(def, next, operatorsFor(question, next.row).includes(clause.op) ? clause.op : operatorsFor(question, next.row)[0]));
    }}>
      <option value="">any row</option>
      {(question.rows ?? []).map(row => <option key={row.id} value={row.id}>{row.label || row.id}</option>)}
    </select>}
    <select aria-label={`${label}: test`} value={clause.op ?? ''} onChange={event => onChange(changeOp(def, clause, event.target.value))}>
      {!ops.includes(clause.op) && <option value={clause.op ?? ''}>{clause.op || 'Pick a test'}</option>}
      {ops.map(op => <option key={op} value={op}>{OP_LABELS[op]}</option>)}
    </select>
    {shape !== 'none' && <ClauseValue def={def} question={question} clause={clause} shape={shape} label={label} onChange={value => onChange({ ...clause, value })} />}
    {onRemove && <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" aria-label={`Remove ${label}`} onClick={onRemove}>Remove</button>}
  </div>;
}

function ClauseValue({ def, question, clause, shape, label, onChange }) {
  const choices = question && ['single', 'multi', 'dropdown'].includes(question.type) ? choicesOf(def, question.id) : null;
  const number = value => (value === '' ? null : Number(value));
  if (shape === 'count') {
    return <input type="number" min={1} aria-label={`${label}: how many`} value={clause.value ?? ''} onChange={event => onChange(number(event.target.value))} />;
  }
  if (shape === 'range') {
    const [low, high] = Array.isArray(clause.value) ? clause.value : [];
    return <span className="cice-clause__range">
      <input type="number" aria-label={`${label}: from`} value={low ?? ''} onChange={event => onChange([number(event.target.value), high ?? null])} />
      <span>and</span>
      <input type="number" aria-label={`${label}: to`} value={high ?? ''} onChange={event => onChange([low ?? null, number(event.target.value)])} />
    </span>;
  }
  const options = choices ?? scalePoints(question).map(point => ({ code: point, label: String(point) }));
  if (shape === 'many' && options.length) {
    const picked = new Set(Array.isArray(clause.value) ? clause.value : []);
    return <span className="cice-clause__many" role="group" aria-label={`${label}: values`}>
      {options.map(option => <label key={option.code} className="cice-pick">
        <input type="checkbox" checked={picked.has(option.code)} onChange={event => onChange(options.map(o => o.code)
          .filter(code => (code === option.code ? event.target.checked : picked.has(code))))} />
        <span>{option.label || `Code ${option.code}`}</span>
      </label>)}
    </span>;
  }
  if (shape === 'one' && choices) {
    return <select aria-label={`${label}: value`} value={clause.value ?? ''} onChange={event => onChange(Number(event.target.value))}>
      {!choices.some(c => c.code === clause.value) && <option value={clause.value ?? ''}>{clause.value ?? 'Pick a choice'}</option>}
      {choices.map(choice => <option key={choice.code} value={choice.code}>{choice.label || `Code ${choice.code}`}</option>)}
    </select>;
  }
  if (shape === 'many') {
    return <ListInput label={`${label}: values`} value={clause.value} onChange={onChange} />;
  }
  return <input type="number" aria-label={`${label}: value`} value={clause.value ?? ''} onChange={event => onChange(number(event.target.value))} />;
}

// Numbers separated by commas, read when the field loses focus so a half-typed list is not lost.
function ListInput({ label, value, onChange }) {
  const [text, setText] = useState(Array.isArray(value) ? value.join(', ') : '');
  return <input aria-label={label} value={text} placeholder="1, 2, 3" onChange={event => setText(event.target.value)}
    onBlur={() => onChange(text.split(',').map(part => part.trim()).filter(Boolean).map(Number))} />;
}
