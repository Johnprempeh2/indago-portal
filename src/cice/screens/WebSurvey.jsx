// The respondent's page for a web link or QR code (/s/<token>): no sign-in. Consent first, then the questions on
// the same engine and controls as the tablet. Each answer is kept on the device and sent as a partial save, so the
// respondent can close the page and carry on later; the finish is checked by the server, which decides the outcome.
import React, { useEffect, useRef, useState } from 'react';
import { render } from '../logic.mjs';
import { answerIssue, answerOf, backStep, iterationName, nextStep, startTest, withAnswer } from '../testmode.mjs';
import { END_TEXT, forgetResponse, loadResponse, readableAccent, saveResponse } from '../weblink.mjs';
import Answer from './Answer.jsx';
import '../cice.css';

// What a respondent reads for each refusal. None of them names a person, a client or a reason beyond the link.
const STOPPED = {
  not_found: ['This link is not available', 'Check that you have the whole link, or ask whoever sent it for a new one.'],
  open_access: ['This link is not available', 'Check that you have the whole link, or ask whoever sent it for a new one.'],
  closed: ['This survey has closed', 'Thank you for your interest. It is no longer taking answers.'],
  already_responded: ['You have already answered', 'This survey takes one set of answers from each person. Thank you for yours.'],
  rate_limited: ['Please wait a moment', 'There have been many tries from this connection. Wait a few minutes, then open the link again.'],
};

export default function WebSurvey({ api, token, storage = globalThis.localStorage, preview = false }) {
  const [loaded, setLoaded] = useState(null);
  const [stopped, setStopped] = useState(null);
  const [kept, setKept] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [ended, setEnded] = useState(null);

  useEffect(() => {
    let active = true;
    const mine = loadResponse(storage, token);
    if (mine?.finished) { setEnded(mine.finished); return undefined; }
    api.survey(token).then(result => {
      if (!active) return;
      setLoaded(result);
      // Carry on only on the version this device answered; a relaunch since then starts again at consent.
      if (mine?.test && mine.version === result.version) setKept(mine);
    }).catch(e => { if (active) (STOPPED[e.code] ? setStopped(e.code) : setError(e)); });
    return () => { active = false; };
  }, [api, token, storage]);

  const keep = value => { setKept(value); saveResponse(storage, token, value); };

  async function begin() {
    setBusy(true); setError(null);
    try {
      const mine = loadResponse(storage, token);
      const started = await api.start(token, mine?.resumeKey);
      if (started.version !== loaded.version) {
        // The server carries on a response it started on an older version, whose questions this page no longer has.
        setError({ message: 'This survey changed since you started it on this device. Ask whoever sent the link for a new one.' });
        return;
      }
      const test = mine?.responseId === started.responseId && mine.test ? mine.test : startTest(loaded.definition, loaded.quotaCounts);
      keep({ responseId: started.responseId, resumeKey: started.resumeKey, version: started.version, test });
      if (test.ended) await finish({ ...test }, started);
    } catch (e) {
      if (STOPPED[e.code]) setStopped(e.code); else setError(e);
    } finally { setBusy(false); }
  }

  async function finish(test, session = kept) {
    setBusy(true); setError(null);
    try {
      const result = await api.save(token, { responseId: session.responseId, resumeKey: session.resumeKey, answers: test.answers, done: true });
      saveResponse(storage, token, { responseId: session.responseId, finished: result.status });
      setEnded(result.status);
    } catch (e) {
      if (e.code === 'already_responded') { forgetResponse(storage, token); setStopped(e.code); return; }
      if (e.code === 'not_found') { forgetResponse(storage, token); setKept(null); }
      setError(e);
    } finally { setBusy(false); }
  }

  const brand = loaded?.survey?.brand;
  const accent = readableAccent(brand?.accent);
  const style = accent ? { '--brand': accent, '--brand-deep': accent, '--brand-hover': accent } : undefined;
  const frame = (children, title) => <div className="cice cice-web" style={style}>
    <header className="cice-web__brand">
      {brand?.logoUrl && /^https:\/\//.test(brand.logoUrl) ? <img src={brand.logoUrl} alt={brand.name} className="cice-web__logo" referrerPolicy="no-referrer" />
        : <span className="cice-web__client">{brand?.name || 'Survey'}</span>}
      {preview && <span className="cice-chip cice-chip--hold">Invented data</span>}
    </header>
    <main className="cice-web__main" aria-label={title}>{children}</main>
    <footer className="cice-web__footer">Survey run with Indago{brand?.name ? ` for ${brand.name}` : ''}.</footer>
  </div>;

  if (ended) {
    return frame(<section className="cice-panel cice-respondent cice-web__end" aria-live="polite">
      <h1 className="cice-respondent__question">{END_TEXT[ended] || END_TEXT.complete}</h1>
      <p className="cice-muted">You can close this page.</p>
    </section>, 'Finished');
  }
  if (stopped) {
    const [heading, text] = STOPPED[stopped];
    return frame(<section className="cice-panel cice-web__end" role="alert"><h1 className="cice-respondent__question">{heading}</h1><p>{text}</p></section>, heading);
  }
  if (!loaded) {
    return frame(error
      ? <section className="cice-panel cice-web__end" role="alert">
          <h1 className="cice-respondent__question">The survey could not open</h1><p>{error.message}</p>
          <button type="button" className="cice-btn" onClick={() => location.reload()}>Try again</button>
        </section>
      : <p className="cice-panel" aria-busy="true">Opening the survey…</p>, 'Survey');
  }
  const def = loaded.definition;
  if (!kept?.test || !kept.responseId) {
    return frame(<section className="cice-panel cice-respondent" aria-labelledby="web-consent">
      <p className="cice-eyebrow">{loaded.survey.name}</p>
      <h1 className="cice-respondent__question" id="web-consent">Before you start</h1>
      <p className="cice-respondent__consent">{def.consent?.text}</p>
      {error && <p className="cice-alert" role="alert">{error.message}</p>}
      <div className="cice-form__actions">
        <button type="button" className="cice-btn" disabled={busy} onClick={begin}>{busy ? 'Starting…' : 'I agree: start the survey'}</button>
      </div>
      <p className="cice-muted cice-web__small">If you do not agree, close this page. Nothing is recorded until you start.</p>
    </section>, 'Consent');
  }
  if (kept.test.ended) {
    // Every question answered, but the finish did not reach the server: send it again from here.
    return frame(<section className="cice-panel cice-respondent cice-web__end">
      <h1 className="cice-respondent__question">Send your answers</h1>
      {error ? <p className="cice-alert" role="alert">{error.message}</p> : <p>Your answers are ready to send.</p>}
      <ProblemList problems={error?.problems} />
      <div className="cice-form__actions cice-respondent__nav">
        <button type="button" className="cice-btn cice-btn--quiet" disabled={busy} onClick={() => keep({ ...kept, test: backStep(def, kept.test) })}>Back</button>
        <button type="button" className="cice-btn" disabled={busy} onClick={() => finish(kept.test)}>{busy ? 'Sending…' : 'Send my answers'}</button>
      </div>
    </section>, 'Send');
  }
  return frame(<Questions def={def} name={loaded.survey.name} counts={loaded.quotaCounts} session={kept} busy={busy}
    onChange={test => keep({ ...kept, test })}
    onStep={test => {
      keep({ ...kept, test });
      // A partial save lets the respondent carry on from another visit; a failed one is caught again at the finish.
      api.save(token, { responseId: kept.responseId, resumeKey: kept.resumeKey, answers: test.answers }).catch(() => {});
    }}
    onEnd={test => { keep({ ...kept, test }); finish(test); }} />, 'Survey');
}

function ProblemList({ problems }) {
  if (!problems?.length) return null;
  return <ul className="cice-problem-list">{problems.slice(0, 5).map((p, i) => <li key={i}>{p.message}</li>)}</ul>;
}

function Questions({ def, name, counts, session, busy, onChange, onStep, onEnd }) {
  const { test } = session;
  const [issue, setIssue] = useState(null);
  const heading = useRef(null);
  const question = def.questions.find(q => q.id === test.current?.questionId);
  const value = test.current ? answerOf(def, test.answers, test.current) : undefined;
  const step = `${test.current?.questionId}-${test.current?.iteration ?? 'x'}`;
  // Move focus to the new question, so a screen reader reads it and a phone scrolls to it.
  useEffect(() => { heading.current?.focus(); }, [step]);
  const guard = action => () => {
    try { setIssue(null); action(); } catch (e) { setIssue(`This question could not be shown: ${e.message}`); }
  };
  const next = guard(() => {
    const problem = answerIssue(question, value);
    if (problem) { setIssue(problem); return; }
    const moved = nextStep(def, test, counts);
    if (moved.ended) onEnd(moved); else onStep(moved);
  });
  const back = guard(() => onChange(backStep(def, test)));
  let shown = null;
  try { shown = question && render(def, question.id, test.answers, test.current.iteration ?? undefined); } catch (e) { shown = { error: e.message }; }
  const id = question ? `web-${question.id}-${test.current.iteration ?? 'x'}` : 'web';
  const loop = test.current && test.current.iteration !== null ? iterationName(def, test.current) : '';
  return <section className="cice-panel cice-respondent">
    <p className="cice-respondent__meta">
      <span className="cice-eyebrow">{name}</span>
      <span className="cice-muted">Question {test.history.length + 1}</span>
      {loop && <span className="cice-chip cice-chip--neutral">{loop}</span>}
    </p>
    {shown?.error && <p className="cice-problem" role="alert">This question could not be shown. Close the page and open the link again.</p>}
    {question && shown && !shown.error && <>
      <h1 className="cice-respondent__question" id={`${id}-text`} ref={heading} tabIndex={-1}>{shown.text}</h1>
      <Answer question={question} shown={shown} value={value} name={id}
        onAnswer={answer => { setIssue(null); onChange({ ...test, answers: withAnswer(def, test.answers, test.current, answer) }); }} />
    </>}
    {issue && <p className="cice-problem cice-respondent__issue" role="alert">{issue}</p>}
    <div className="cice-form__actions cice-respondent__nav">
      <button type="button" className="cice-btn cice-btn--quiet" onClick={back} disabled={!test.history.length || busy}>Back</button>
      <button type="button" className="cice-btn" onClick={next} disabled={busy}>Next</button>
    </div>
  </section>;
}
