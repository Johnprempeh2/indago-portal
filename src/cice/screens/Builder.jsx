// The survey builder: edit the draft's questions, consent, rules, quotas and loops, try it in test mode, save it,
// and launch and lock a version. Problems come from the shared engine's `validate`, the same check the server runs
// at launch, so the builder shows exactly what launch would refuse. Test mode runs the same engine as the tablet.
// Supervisors, closed surveys and locked versions open read-only, and can still be tested.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { validate } from '../logic.mjs';
import { can } from '../nav.mjs';
import {
  CHOICE_TYPES, CUSTOM_SCALE_TYPES, TYPE_LABELS, addQuestion, carrySources, changeType, countErrors, lockedFacts,
  moveQuestion, nextCode, nextRowId, placeProblems, removeQuestion, sameDefinition, updateQuestion,
} from '../builder.mjs';
import { Link, PageHeader, StatusChip, formatDate, messageFor } from './parts.jsx';
import LogicEditor from './LogicEditor.jsx';
import TestMode from './TestMode.jsx';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const TABS = [['questions', 'Questions'], ['logic', 'Logic'], ['test', 'Test']];
const numberOrNull = value => (value === '' ? null : Number(value));

export default function Builder({ api, me, id, go, base }) {
  const [survey, setSurvey] = useState(null);
  const [locked, setLocked] = useState(null);
  const [def, setDef] = useState(null);
  const [rowVersion, setRowVersion] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [selected, setSelected] = useState(0);
  const [view, setView] = useState('draft');
  const [viewDef, setViewDef] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [addType, setAddType] = useState('single');
  const [tab, setTab] = useState('questions');

  const load = useCallback(async () => {
    setError(null);
    const result = await api.survey(id);
    const newest = result.currentVersion ? await api.version(id, result.currentVersion) : null;
    setSurvey(result);
    setLocked(newest?.definition ?? null);
    setDef(result.draft?.definition ?? null);
    setRowVersion(result.rowVersion);
    setDirty(false);
    setView('draft');
    setViewDef(null);
  }, [api, id]);

  useEffect(() => {
    let active = true;
    setSurvey(null);
    load().catch(e => { if (active) setError(e); });
    return () => { active = false; };
  }, [load]);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [dirty]);

  const problems = useMemo(() => (def ? validate(def, { locked }) : []), [def, locked]);
  const facts = useMemo(() => lockedFacts(locked), [locked]);

  const back = <Link to={`/${id}`} base={base} go={go} className="cice-back">Survey page</Link>;
  if (!survey) {
    return <>{back}{error
      ? <p className="cice-alert" role="alert">{error.code === 'not_found' ? 'That survey was not found.' : messageFor(error)}</p>
      : <p className="cice-panel" aria-busy="true">Loading the questions…</p>}</>;
  }

  const builder = can(me, 'buildSurvey');
  const closed = survey.status === 'closed';
  const onDraft = view === 'draft';
  const readOnly = !builder || closed || !onDraft;
  const shown = onDraft ? def : viewDef;
  const questions = shown?.questions ?? [];
  const index = Math.min(selected, Math.max(0, questions.length - 1));
  const placed = placeProblems(onDraft ? problems : []);
  const errors = countErrors(problems);
  const warnings = problems.length - errors;
  const nextVersion = (survey.currentVersion ?? 0) + 1;
  const unchanged = sameDefinition(def, locked);
  const errorCount = list => list.filter(p => p.severity === 'error').length;
  const questionErrors = errorCount([...[...placed.byQuestion.values()].flat(), ...placed.consent, ...placed.other]);
  const logicErrors = errorCount([...placed.byItem.values()].flat());

  const edit = next => { setDef(next); setDirty(true); setNotice(null); setConfirming(false); };

  async function pickView(value) {
    setError(null);
    if (value === 'draft') { setView('draft'); setViewDef(null); return; }
    try {
      const version = await api.version(id, value);
      setViewDef(version.definition); setView(value); setSelected(0);
    } catch (e) { setError(e); }
  }

  async function save() {
    setBusy('save'); setError(null); setNotice(null);
    try {
      const result = await api.saveDraft(id, { rowVersion, definition: def });
      setRowVersion(result.rowVersion); setDirty(false);
      setNotice('Draft saved.');
      return result.rowVersion;
    } catch (e) {
      setError(e);
      return null;
    } finally { setBusy(null); }
  }

  async function launch() {
    setBusy('launch'); setError(null); setNotice(null);
    try {
      let current = rowVersion;
      if (dirty) {
        const result = await api.saveDraft(id, { rowVersion, definition: def });
        current = result.rowVersion; setRowVersion(current); setDirty(false);
      }
      const result = await api.launch(id, current);
      await load();
      setConfirming(false);
      setNotice(`Version ${result.version} is launched and locked. New interviews record version ${result.version}.`);
    } catch (e) {
      setError(e); setConfirming(false);
    } finally { setBusy(null); }
  }

  // Every problem, each linked to the tab (and question) where it is fixed.
  const allProblems = onDraft && problems.length > 0 && <section className="cice-panel" aria-labelledby={`all-problems-${tab}`}>
    <h2 id={`all-problems-${tab}`} className="cice-panel__title">All problems</h2>
    <ul className="cice-problem-list">{problems.map((p, i) => {
      const at = /^questions\[(\d+)\]/.exec(p.path);
      const logic = /^(rules|quotas|loops)\[/.test(p.path);
      const open = at ? () => { setTab('questions'); setSelected(Number(at[1])); } : logic && tab !== 'logic' ? () => setTab('logic') : null;
      return <li key={i} className={p.severity === 'error' ? 'cice-problem' : 'cice-warning'}>
        {open ? <button type="button" className="cice-linkish" onClick={open}>{p.message}</button> : p.message}
        {p.severity !== 'error' && <span className="cice-muted"> (warning)</span>}
      </li>;
    })}</ul>
  </section>;

  function add() {
    const result = addQuestion(def, addType, questions.length ? index : null);
    edit(result.def); setSelected(result.index);
  }

  const actions = <>
    <StatusChip status={survey.status} />
    {survey.versions?.length > 0 && <label className="cice-inline-field">
      <span className="cice-visually-hidden">Show</span>
      <select value={view} onChange={event => pickView(event.target.value)} disabled={dirty}>
        <option value="draft">{builder && !closed ? 'Draft (editing)' : 'Draft'}</option>
        {survey.versions.map(v => <option key={v.number} value={String(v.number)}>Version {v.number}, locked</option>)}
      </select>
    </label>}
  </>;

  return <>
    {back}
    <PageHeader eyebrow={`${survey.service}, ${survey.wave}`} title={survey.name} actions={actions} />

    {!onDraft && <p className="cice-banner">Version {view} is locked. Interviews that used it keep these questions. You are reading it, not editing it.</p>}
    {onDraft && closed && <p className="cice-banner">This survey is closed, so its draft cannot change. Start a new wave from the survey page to ask these questions again.</p>}
    {onDraft && !builder && !closed && <p className="cice-banner">You can read the questions. Researchers and admins edit them.</p>}

    {onDraft && !readOnly && <div className="cice-toolbar" role="region" aria-label="Save and launch">
      <p className="cice-toolbar__state" aria-live="polite">
        {dirty ? <span className="cice-chip cice-chip--hold">Unsaved changes</span> : <span className="cice-chip cice-chip--good">Saved</span>}
        <span>{errors ? `${plural(errors, 'problem')} to fix before launch`
          : unchanged ? `Same as version ${survey.currentVersion}, so there is nothing new to launch` : 'Ready to launch'}{warnings ? `, ${plural(warnings, 'warning')}` : ''}</span>
      </p>
      <div className="cice-toolbar__actions">
        <button type="button" className="cice-btn cice-btn--quiet" onClick={save} disabled={!dirty || Boolean(busy)}>{busy === 'save' ? 'Saving…' : 'Save draft'}</button>
        <button type="button" className="cice-btn" onClick={() => setConfirming(true)} disabled={Boolean(errors) || unchanged || Boolean(busy) || confirming}
          aria-describedby={errors ? 'launch-blocked' : undefined}>Launch and lock</button>
      </div>
      {errors > 0 && <p id="launch-blocked" className="cice-caption cice-toolbar__why">Launch opens when the problems below are fixed.</p>}
    </div>}

    {confirming && <section className="cice-panel cice-confirm" role="alertdialog" aria-labelledby="confirm-title" aria-describedby="confirm-text">
      <h2 id="confirm-title" className="cice-panel__title">Launch and lock version {nextVersion}?</h2>
      <p id="confirm-text">From now on, new interviews use version {nextVersion}{dirty ? ', and your unsaved changes are saved first' : ''}.
        Its questions, types, choice codes and grid rows stay in every later version, so waves can be compared.
        You can keep editing the draft and launch again later.</p>
      <div className="cice-form__actions">
        <button type="button" className="cice-btn" onClick={launch} disabled={Boolean(busy)}>{busy === 'launch' ? 'Launching…' : `Launch version ${nextVersion}`}</button>
        <button type="button" className="cice-btn cice-btn--quiet" onClick={() => setConfirming(false)} disabled={Boolean(busy)}>Not yet</button>
      </div>
    </section>}

    {notice && <p className="cice-success" role="status">{notice}</p>}
    {error && <div className="cice-alert" role="alert">
      <p>{messageFor(error)}</p>
      {error.problems?.length > 0 && <ul>{error.problems.filter(p => p.severity === 'error').map((p, i) => <li key={i}>{p.message}</li>)}</ul>}
      {error.code === 'stale' && <button type="button" className="cice-btn cice-btn--sm cice-btn--quiet" onClick={() => load().catch(setError)}>Reload the survey (your unsaved changes are lost)</button>}
    </div>}

    <div className="cice-tabs" role="tablist" aria-label="Builder">
      {TABS.map(([value, label]) => {
        const count = value === 'questions' ? questionErrors : value === 'logic' ? logicErrors : 0;
        return <button key={value} type="button" role="tab" id={`tab-${value}`} aria-controls={`panel-${value}`} aria-selected={tab === value}
          className="cice-tab" onClick={() => setTab(value)}>
          {label}{count > 0 && <span className="cice-badge" aria-label={plural(count, 'problem')}>{count}</span>}
        </button>;
      })}
    </div>

    {tab === 'questions' && <div className="cice-builder" role="tabpanel" id="panel-questions" aria-labelledby="tab-questions">
      <nav className="cice-panel cice-outline" aria-label="Questions">
        <h2 className="cice-panel__title">Questions <span className="cice-muted">{questions.length}</span></h2>
        {questions.length
          ? <ol className="cice-outline__list">{questions.map((q, i) => {
              const count = placed.byQuestion.get(i)?.filter(p => p.severity === 'error').length || 0;
              return <li key={i}>
                <button type="button" className="cice-outline__item" aria-current={i === index ? 'true' : undefined} onClick={() => setSelected(i)}>
                  <span className="cice-mono cice-outline__id">{q.id || '—'}</span>
                  <span className="cice-outline__text">{q.text?.trim() || <em className="cice-muted">No text yet</em>}</span>
                  <span className="cice-outline__meta">{TYPE_LABELS[q.type] || q.type}{count > 0 && <span className="cice-badge" aria-label={plural(count, 'problem')}>{count}</span>}</span>
                </button>
              </li>;
            })}</ol>
          : <p className="cice-muted">No questions yet. Add the first one below.</p>}
        {!readOnly && <div className="cice-outline__add">
          <label className="cice-field">
            <span>New question type</span>
            <select value={addType} onChange={event => setAddType(event.target.value)}>
              {Object.entries(TYPE_LABELS).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
            </select>
          </label>
          <button type="button" className="cice-btn cice-btn--quiet" onClick={add}>{questions.length ? 'Add after this question' : 'Add a question'}</button>
        </div>}
      </nav>

      <div className="cice-builder__main">
        {questions[index] && <QuestionEditor key={`${view}-${index}`} def={shown} index={index} question={questions[index]} facts={facts}
          readOnly={readOnly} problems={placed.byQuestion.get(index) || []}
          onChange={next => edit(updateQuestion(def, index, next))}
          onReplace={next => edit({ ...def, questions: def.questions.map((q, i) => (i === index ? next : q)) })}
          onMove={delta => { edit(moveQuestion(def, index, delta)); setSelected(index + delta); }}
          onRemove={() => { edit(removeQuestion(def, index)); setSelected(Math.max(0, index - 1)); }} />}

        <section className="cice-panel" aria-labelledby="consent-title">
          <h2 id="consent-title" className="cice-panel__title">Consent</h2>
          <fieldset className="cice-fieldset" disabled={readOnly}>
            <label className="cice-field">
              <span>What people agree to before they start</span>
              <textarea rows={3} value={shown?.consent?.text ?? ''} maxLength={4000}
                aria-invalid={placed.consent.some(p => p.path === 'consent.text') || undefined}
                onChange={event => edit({ ...def, consent: { ...def.consent, text: event.target.value } })} />
            </label>
            <label className="cice-check">
              <input type="checkbox" checked={Boolean(shown?.consent?.gps)} onChange={event => edit({ ...def, consent: { ...def.consent, gps: event.target.checked } })} />
              <span>Consent also covers recording the interview's location</span>
            </label>
          </fieldset>
          <Problems list={placed.consent} />
        </section>

        <Problems list={placed.other} />

        {allProblems}

        {survey.versions?.length > 0 && <p className="cice-caption">Newest locked version: {survey.currentVersion}, {formatDate(survey.versions.at(-1).lockedAt)}.</p>}
      </div>
    </div>}

    {tab === 'logic' && <div className="cice-logic-tab" role="tabpanel" id="panel-logic" aria-labelledby="tab-logic">
      <LogicEditor def={shown} readOnly={readOnly} placed={placed} quotaCounts={survey.quotaCounts} onChange={edit} />
      {allProblems}
    </div>}

    {tab === 'test' && <div role="tabpanel" id="panel-test" aria-labelledby="tab-test">
      <TestMode key={view} def={shown} quotaCounts={survey.quotaCounts} errors={onDraft ? errors : 0} unsaved={onDraft && dirty} />
    </div>}
  </>;
}

function Problems({ list }) {
  if (!list.length) return null;
  return <ul className="cice-problem-list">{list.map((p, i) => <li key={i} className={p.severity === 'error' ? 'cice-problem' : 'cice-warning'}>{p.message}</li>)}</ul>;
}

function QuestionEditor({ def, index, question, facts, readOnly, problems, onChange, onReplace, onMove, onRemove }) {
  const launched = facts.has(question.id) && !readOnly;
  const total = def.questions.length;
  const invalid = key => problems.some(p => p.path === `questions[${index}].${key}` || p.path.startsWith(`questions[${index}].${key}[`)) || undefined;
  // Only the list itself (for example "needs at least one choice"), or one item of it, is marked.
  const exact = key => problems.some(p => p.path === `questions[${index}].${key}`) || undefined;
  const sources = carrySources(def, index);
  const carried = Boolean(question.carryForward);

  return <section className="cice-panel cice-editor" aria-labelledby="editor-title">
    <header className="cice-editor__head">
      <h2 id="editor-title" className="cice-panel__title">Question {index + 1} of {total}</h2>
      {launched && <span className="cice-chip cice-chip--neutral">In a launched version</span>}
    </header>
    <fieldset className="cice-fieldset" disabled={readOnly}>
      <div className="cice-form__row">
        <label className="cice-field">
          <span>Question id</span>
          <input className="cice-mono" value={question.id ?? ''} maxLength={24} readOnly={launched} aria-invalid={invalid('id')}
            onChange={event => onChange({ id: event.target.value })} />
          <small className="cice-hint">{launched ? 'Launched, so the id stays.' : 'Lower case, used as the export variable name.'}</small>
        </label>
        <label className="cice-field">
          <span>Type</span>
          <select value={question.type} disabled={launched} aria-invalid={invalid('type')} onChange={event => onReplace(changeType(question, event.target.value))}>
            {Object.entries(TYPE_LABELS).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
          </select>
          {launched && <small className="cice-hint">Launched, so the type stays. Add a new question instead.</small>}
        </label>
      </div>
      <label className="cice-field">
        <span>{question.type === 'info' ? 'Text to show' : 'Question text'}</span>
        <textarea rows={2} value={question.text ?? ''} maxLength={2000} aria-invalid={invalid('text')} onChange={event => onChange({ text: event.target.value })} />
        <small className="cice-hint">Write {'{{q1}}'} to show the answer to an earlier question.</small>
      </label>
      {question.type !== 'info' && <label className="cice-check">
        <input type="checkbox" checked={Boolean(question.required)} onChange={event => onChange({ required: event.target.checked })} />
        <span>An answer is required</span>
      </label>}

      {CHOICE_TYPES.includes(question.type) && <div className="cice-subsection">
        <label className="cice-field">
          <span>Choices</span>
          <select value={carried ? question.carryForward.from : ''} disabled={launched}
            onChange={event => {
              const from = event.target.value;
              if (!from) { const { carryForward, ...rest } = question; onReplace({ ...rest, choices: [{ code: 1, label: '' }, { code: 2, label: '' }] }); }
              else { const { choices, ...rest } = question; onReplace({ ...rest, carryForward: { from, keep: question.carryForward?.keep ?? 'selected' } }); }
            }}>
            <option value="">Its own list</option>
            {sources.map(source => <option key={source.id} value={source.id}>Carried forward from {source.id}</option>)}
          </select>
        </label>
        {carried
          ? <label className="cice-field">
              <span>Keep the choices that were</span>
              <select value={question.carryForward.keep} aria-invalid={invalid('carryForward')}
                onChange={event => onChange({ carryForward: { ...question.carryForward, keep: event.target.value } })}>
                <option value="selected">picked at {question.carryForward.from}</option>
                <option value="not_selected">not picked at {question.carryForward.from}</option>
              </select>
            </label>
          : <ChoiceList question={question} facts={facts} launched={launched} invalid={exact('choices')} itemInvalid={i => exact(`choices[${i}]`)} onChange={onChange} />}
      </div>}

      {question.type === 'grid' && <RowList question={question} facts={facts} launched={launched} invalid={exact('rows')} itemInvalid={i => exact(`rows[${i}]`)} onChange={onChange} />}
      {CUSTOM_SCALE_TYPES.includes(question.type) && <ScaleEditor question={question} invalid={invalid('scale')} onChange={onChange} onReplace={onReplace} />}
      {question.type === 'nps' && <p className="cice-muted">NPS always runs from 0 (not at all likely) to 10 (extremely likely).</p>}
      {question.type === 'numeric' && <div className="cice-form__row">
        {['min', 'max'].map(key => <label key={key} className="cice-field">
          <span>{key === 'min' ? 'Lowest answer (optional)' : 'Highest answer (optional)'}</span>
          <input type="number" value={question[key] ?? ''} aria-invalid={invalid(key)} onChange={event => {
            const { [key]: _, ...rest } = question;
            onReplace(event.target.value === '' ? rest : { ...rest, [key]: Number(event.target.value) });
          }} />
        </label>)}
      </div>}
    </fieldset>
    <Problems list={problems} />
    {!readOnly && <div className="cice-form__actions cice-editor__actions">
      <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={() => onMove(-1)} disabled={index === 0}>Move up</button>
      <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={() => onMove(1)} disabled={index === total - 1}>Move down</button>
      <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm cice-btn--danger" onClick={onRemove} disabled={launched}
        title={launched ? 'In a launched version: hide it with a display rule instead.' : undefined}>Remove question</button>
    </div>}
  </section>;
}

function ChoiceList({ question, facts, launched, invalid, itemInvalid, onChange }) {
  const choices = question.choices ?? [];
  const set = (i, patch) => onChange({ choices: choices.map((c, n) => (n === i ? { ...c, ...patch } : c)) });
  return <div className="cice-rows" aria-invalid={invalid}>
    <div className="cice-rows__head" aria-hidden="true"><span>Code</span><span>Label</span><span>Hidden</span><span /></div>
    {choices.map((choice, i) => {
      const fixed = launched && facts.codeLocked(question.id, choice.code);
      return <div key={i} className="cice-rows__row">
        <input className="cice-mono" type="number" aria-invalid={itemInvalid(i)} aria-label={`Choice ${i + 1} code`} value={choice.code ?? ''} readOnly={fixed}
          onChange={event => set(i, { code: numberOrNull(event.target.value) })} />
        <input aria-invalid={itemInvalid(i)} aria-label={`Choice ${i + 1} label`} value={choice.label ?? ''} maxLength={300} onChange={event => set(i, { label: event.target.value })} />
        <input type="checkbox" aria-label={`Hide choice ${i + 1}`} checked={Boolean(choice.hidden)}
          onChange={event => {
            const { hidden, ...rest } = choice;
            onChange({ choices: choices.map((c, n) => (n === i ? (event.target.checked ? { ...rest, hidden: true } : rest) : c)) });
          }} />
        <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" disabled={fixed} aria-label={`Remove choice ${i + 1}`}
          title={fixed ? 'Launched: hide it instead.' : undefined} onClick={() => onChange({ choices: choices.filter((_, n) => n !== i) })}>Remove</button>
      </div>;
    })}
    <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={() => onChange({ choices: [...choices, { code: nextCode(choices), label: '' }] })}>Add a choice</button>
    {launched && <small className="cice-hint">Codes in a launched version stay. Hide a choice to stop offering it.</small>}
  </div>;
}

function RowList({ question, facts, launched, invalid, itemInvalid, onChange }) {
  const rows = question.rows ?? [];
  const set = (i, patch) => onChange({ rows: rows.map((r, n) => (n === i ? { ...r, ...patch } : r)) });
  return <div className="cice-subsection">
    <p className="cice-label">Rows</p>
    <div className="cice-rows cice-rows--grid" aria-invalid={invalid}>
      <div className="cice-rows__head" aria-hidden="true"><span>Row id</span><span>Label</span><span /></div>
      {rows.map((row, i) => {
        const fixed = launched && facts.rowLocked(question.id, row.id);
        return <div key={i} className="cice-rows__row">
          <input className="cice-mono" aria-invalid={itemInvalid(i)} aria-label={`Row ${i + 1} id`} value={row.id ?? ''} maxLength={16} readOnly={fixed} onChange={event => set(i, { id: event.target.value })} />
          <input aria-invalid={itemInvalid(i)} aria-label={`Row ${i + 1} label`} value={row.label ?? ''} maxLength={300} onChange={event => set(i, { label: event.target.value })} />
          <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" disabled={fixed} aria-label={`Remove row ${i + 1}`}
            onClick={() => onChange({ rows: rows.filter((_, n) => n !== i) })}>Remove</button>
        </div>;
      })}
      <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={() => onChange({ rows: [...rows, { id: nextRowId(rows), label: '' }] })}>Add a row</button>
    </div>
  </div>;
}

function ScaleEditor({ question, invalid, onChange, onReplace }) {
  const custom = question.scale && typeof question.scale === 'object';
  const scale = custom ? question.scale : null;
  const setScale = patch => onChange({ scale: { ...scale, ...patch } });
  return <div className="cice-subsection">
    <label className="cice-check">
      <input type="checkbox" checked={!custom} onChange={event => {
        const { scale: _, ...rest } = question;
        onReplace(event.target.checked ? rest : { ...rest, scale: { min: 1, max: 5, labels: ['', ''] } });
      }} />
      <span>Use the standard 1 to 5 scale for this type</span>
    </label>
    {custom && <div className="cice-scale" aria-invalid={invalid}>
      <label className="cice-field"><span>From</span>
        <input type="number" value={scale.min ?? ''} onChange={event => setScale({ min: numberOrNull(event.target.value) })} /></label>
      <label className="cice-field"><span>To</span>
        <input type="number" value={scale.max ?? ''} onChange={event => setScale({ max: numberOrNull(event.target.value) })} /></label>
      <label className="cice-field cice-field--grow"><span>Low end label</span>
        <input value={scale.labels?.[0] ?? ''} maxLength={80} onChange={event => setScale({ labels: [event.target.value, scale.labels?.[1] ?? ''] })} /></label>
      <label className="cice-field cice-field--grow"><span>High end label</span>
        <input value={scale.labels?.[1] ?? ''} maxLength={80} onChange={event => setScale({ labels: [scale.labels?.[0] ?? '', event.target.value] })} /></label>
    </div>}
  </div>;
}
