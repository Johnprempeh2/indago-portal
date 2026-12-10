// The builder's Test tab: answer the survey as a respondent would, on the same engine as the tablet and the web
// link, with a "why" panel that says why each question was shown, hidden, skipped or not reached. Nothing is saved.
// Quota counts start from the live survey's and can be changed here to try a full quota.
import React, { useMemo, useState } from 'react';
import { checkAnswers, render } from '../logic.mjs';
import { END_LABELS, answerIssue, answerOf, answerText, backStep, explainTest, iterationName, nextStep, scalePoints, startTest, withAnswer } from '../testmode.mjs';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function TestMode({ def, quotaCounts, errors, unsaved }) {
  const quotas = def?.quotas ?? [];
  const [counts, setCounts] = useState(() => Object.fromEntries(quotas.map(q => [q.id, Number(quotaCounts?.[q.id] ?? 0)])));
  const [test, setTest] = useState(null);
  const [issue, setIssue] = useState(null);

  const run = useMemo(() => {
    try {
      return { why: test ? explainTest(def, test, counts) : [], error: null };
    } catch (e) { return { why: [], error: e }; }
  }, [def, test, counts]);

  const guard = action => () => {
    try { setIssue(null); action(); } catch (e) { setTest(null); setIssue(`The engine could not run this survey: ${e.message} Fix the problems on the Questions and Logic tabs, then start again.`); }
  };
  const start = guard(() => setTest(startTest(def, counts)));
  const restart = next => { setCounts(next); setTest(null); setIssue(null); };

  const question = test?.current ? def.questions.find(q => q.id === test.current.questionId) : null;
  const value = test?.current ? answerOf(def, test.answers, test.current) : undefined;
  const next = guard(() => {
    const problem = answerIssue(question, value);
    if (problem) { setIssue(problem); return; }
    setTest(nextStep(def, test, counts));
  });
  const back = guard(() => setTest(backStep(def, test)));

  return <div className="cice-test">
    <div className="cice-test__main">
      {unsaved && <p className="cice-banner">You are testing your unsaved changes.</p>}
      {errors > 0 && <p className="cice-banner">The survey has {plural(errors, 'problem')} to fix before launch, so a test may stop early or differ from the launched survey.</p>}

      <section className="cice-panel cice-respondent" aria-labelledby="respondent-title" aria-live="polite">
        <p className="cice-eyebrow" id="respondent-title">What the respondent sees</p>
        {!test && <>
          <h2 className="cice-respondent__question">Before we start</h2>
          <p className="cice-respondent__consent">{def?.consent?.text?.trim() || <em className="cice-muted">No consent text yet. Add it on the Questions tab.</em>}</p>
          <div className="cice-form__actions">
            <button type="button" className="cice-btn" onClick={start} disabled={!def?.questions?.length}>Agree and start the test</button>
          </div>
        </>}
        {test?.current && question && <CurrentQuestion def={def} test={test} question={question} value={value}
          onAnswer={answer => { setIssue(null); setTest({ ...test, answers: withAnswer(def, test.answers, test.current, answer) }); }} />}
        {test?.ended && <Ended def={def} test={test} counts={counts} />}
        {issue && <p className="cice-problem cice-respondent__issue" role="alert">{issue}</p>}
        {test && <div className="cice-form__actions cice-respondent__nav">
          <button type="button" className="cice-btn cice-btn--quiet" onClick={back} disabled={!test.history.length}>Back</button>
          {test.current && <button type="button" className="cice-btn" onClick={next}>Next</button>}
          <button type="button" className="cice-btn cice-btn--quiet" onClick={() => restart(counts)}>Start again</button>
        </div>}
      </section>

      {quotas.length > 0 && <section className="cice-panel" aria-labelledby="test-quotas">
        <h2 id="test-quotas" className="cice-panel__title">Quotas in this test</h2>
        <p className="cice-muted">Counts start from the survey's real counts. Change one to see what a full quota does; only this test uses it, and the test starts again.</p>
        <ul className="cice-quota-list">{quotas.map(quota => {
          const full = Number.isInteger(quota.target) && counts[quota.id] >= quota.target;
          return <li key={quota.id} className="cice-quota">
            <span className="cice-mono">{quota.id}</span>
            <span className="cice-quota__label">{quota.label || 'No label'}<small className="cice-muted">{quota.onFull === 'end' ? 'Ends interviews when full' : 'Only counts'}</small></span>
            <label className="cice-quota__count">
              <span className="cice-visually-hidden">{quota.id} counted so far</span>
              <input type="number" min={0} value={counts[quota.id] ?? 0} onChange={event => restart({ ...counts, [quota.id]: Math.max(0, Number(event.target.value) || 0) })} />
              <span className="cice-muted">of {quota.target ?? '?'}</span>
            </label>
            <span className={`cice-chip cice-chip--${full ? 'hold' : 'good'}`}>{full ? 'Full' : 'Open'}</span>
          </li>;
        })}</ul>
      </section>}
    </div>

    <section className="cice-panel cice-why" aria-labelledby="why-title">
      <h2 id="why-title" className="cice-panel__title">Why this path</h2>
      {!test && <p className="cice-muted">Start the test to see, question by question, why each one is shown, hidden, skipped or not reached.</p>}
      {run.error && <p className="cice-problem" role="alert">The engine could not explain this survey: {run.error.message}</p>}
      {test && !run.error && <ol className="cice-why__list">{run.why.map((entry, i) => {
        const q = def.questions.find(item => item.id === entry.questionId);
        const step = { questionId: entry.questionId, iteration: entry.iteration ?? null };
        const here = test.current && test.current.questionId === step.questionId && test.current.iteration === step.iteration && entry.shown;
        const given = entry.shown && !here ? answerText(def, q, answerOf(def, test.answers, step)) : '';
        const state = here ? 'here' : entry.shown ? 'shown' : entry.text === 'Not reached yet' ? 'later' : 'hidden';
        return <li key={i} className={`cice-why__item cice-why__item--${state}`} aria-current={here ? 'step' : undefined}>
          <span className="cice-mono cice-why__id">{entry.questionId}{step.iteration !== null && <span className="cice-why__iteration">{iterationName(def, step)}</span>}</span>
          <span className="cice-why__text">
            {here ? 'On screen now' : entry.text}
            {given && <span className="cice-why__answer">Answer: {given}</span>}
          </span>
        </li>;
      })}</ol>}
    </section>
  </div>;
}

function CurrentQuestion({ def, test, question, value, onAnswer }) {
  let shown;
  try {
    shown = render(def, question.id, test.answers, test.current.iteration ?? undefined);
  } catch (e) {
    return <p className="cice-problem" role="alert">The engine could not show {question.id}: {e.message}</p>;
  }
  const name = `answer-${question.id}-${test.current.iteration ?? 'x'}`;
  const loop = test.current.iteration !== null ? iterationName(def, test.current) : '';
  return <div className="cice-respondent__body">
    <p className="cice-respondent__meta">
      <span className="cice-mono">{question.id}</span>{loop && <span className="cice-chip cice-chip--neutral">{loop}</span>}
      {question.required && question.type !== 'info' && <span className="cice-muted">Required</span>}
    </p>
    <h2 className="cice-respondent__question" id={`${name}-text`}>{shown.text}</h2>
    <Answer question={question} shown={shown} value={value} name={name} onAnswer={onAnswer} />
  </div>;
}

function Answer({ question, shown, value, name, onAnswer }) {
  const labelled = { 'aria-labelledby': `${name}-text` };
  const { type } = question;
  if (type === 'info') return null;
  if (type === 'single') {
    return <div className="cice-options" role="radiogroup" {...labelled}>{shown.choices.map(choice => <label key={choice.code} className="cice-option">
      <input type="radio" name={name} checked={value === choice.code} onChange={() => onAnswer(choice.code)} /><span>{choice.label}</span>
    </label>)}</div>;
  }
  if (type === 'multi') {
    const picked = new Set(Array.isArray(value) ? value : []);
    return <div className="cice-options" role="group" {...labelled}>{shown.choices.map(choice => <label key={choice.code} className="cice-option">
      <input type="checkbox" checked={picked.has(choice.code)} onChange={event => onAnswer(shown.choices.map(c => c.code)
        .filter(code => (code === choice.code ? event.target.checked : picked.has(code))))} /><span>{choice.label}</span>
    </label>)}</div>;
  }
  if (type === 'dropdown') {
    return <select className="cice-respondent__input" value={value ?? ''} {...labelled} onChange={event => onAnswer(event.target.value === '' ? undefined : Number(event.target.value))}>
      <option value="">Pick one</option>
      {shown.choices.map(choice => <option key={choice.code} value={choice.code}>{choice.label}</option>)}
    </select>;
  }
  if (type === 'grid') {
    const points = scalePoints(question);
    const given = value && typeof value === 'object' ? value : {};
    return <div className="cice-grid-answer" {...labelled} role="group">
      <p className="cice-scale-ends"><span>{points[0]} {shown.scale?.labels?.[0]}</span><span>{points.at(-1)} {shown.scale?.labels?.[1]}</span></p>
      {(question.rows ?? []).map(row => <div key={row.id} className="cice-grid-answer__row" role="radiogroup" aria-label={row.label}>
        <span className="cice-grid-answer__label">{row.label}</span>
        <Points points={points} name={`${name}-${row.id}`} value={given[row.id]} onPick={point => onAnswer({ ...given, [row.id]: point })} />
      </div>)}
    </div>;
  }
  if (shown.scale) {
    const points = scalePoints(question);
    return <div {...labelled} role="radiogroup">
      <Points points={points} name={name} value={value} onPick={onAnswer} />
      <p className="cice-scale-ends"><span>{points[0]} {shown.scale.labels?.[0]}</span><span>{points.at(-1)} {shown.scale.labels?.[1]}</span></p>
    </div>;
  }
  if (type === 'numeric') {
    return <input className="cice-respondent__input" type="number" {...labelled} value={value ?? ''} min={question.min} max={question.max}
      onChange={event => onAnswer(event.target.value === '' ? undefined : Number(event.target.value))} />;
  }
  if (type === 'comment') {
    return <textarea className="cice-respondent__input" rows={4} maxLength={5000} {...labelled} value={value ?? ''} onChange={event => onAnswer(event.target.value)} />;
  }
  return <input className="cice-respondent__input" maxLength={500} {...labelled} value={value ?? ''} onChange={event => onAnswer(event.target.value)} />;
}

function Points({ points, name, value, onPick }) {
  return <div className="cice-points">{points.map(point => <label key={point} className="cice-point">
    <input type="radio" name={name} checked={value === point} onChange={() => onPick(point)} /><span>{point}</span>
  </label>)}</div>;
}

function Ended({ def, test, counts }) {
  const problems = checkAnswers(def, test.answers, counts);
  const { status, endedBy } = test.ended;
  return <div className="cice-respondent__body">
    <p className="cice-respondent__meta"><span className={`cice-chip cice-chip--${status === 'complete' ? 'good' : 'hold'}`}>{END_LABELS[status] || status}</span>
      {endedBy && <span className="cice-muted">by {endedBy}</span>}</p>
    <h2 className="cice-respondent__question">The interview has ended</h2>
    <p>It ended after {plural(test.history.length, 'question')}. On a tablet this interview would be saved as {(END_LABELS[status] || status).toLowerCase()}.</p>
    {problems.length
      ? <div className="cice-alert"><p>The server would refuse these answers:</p><ul>{problems.map((p, i) => <li key={i}>{p.message}</li>)}</ul></div>
      : <p className="cice-success">The server's check accepts these answers.</p>}
  </div>;
}
