// The field tablet: an interviewer downloads their surveys, interviews with no connection, and sends finished
// interviews when the tablet is online. Interviews are saved on the device after every answer (tablet.mjs);
// the questions run on the same engine and controls as the builder's test mode.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { render } from '../logic.mjs';
import { END_LABELS, answerIssue, answerOf, backStep, iterationName, nextStep, withAnswer } from '../testmode.mjs';
import {
  abandonCurrent, beginInterview, finishCurrent, isOpen, loadDevice, localCounts, pendingOf, rejectedOf,
  removeInterview, retryRejected, saveDevice, syncAll, syncState, updateCurrent, withAssignments,
} from '../tablet.mjs';
import Answer from './Answer.jsx';
import { PageHeader, formatDate, messageFor } from './parts.jsx';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const timeOf = value => new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const FULL = 'This tablet has no room left to save. Send your interviews, then try again.';

function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    addEventListener('online', on); addEventListener('offline', off);
    return () => { removeEventListener('online', on); removeEventListener('offline', off); };
  }, []);
  return online;
}

// Chrome offers "Install app" through this event; other browsers use their own menu.
function useInstall() {
  const [prompt, setPrompt] = useState(null);
  useEffect(() => {
    const keep = event => { event.preventDefault(); setPrompt(event); };
    addEventListener('beforeinstallprompt', keep);
    return () => removeEventListener('beforeinstallprompt', keep);
  }, []);
  return prompt && (async () => { await prompt.prompt(); setPrompt(null); });
}

export default function Tablet({ api, me, storage = globalThis.localStorage }) {
  const memberId = me.memberId;
  const [device, setDevice] = useState(() => loadDevice(storage, memberId));
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [storeError, setStoreError] = useState(null);
  const [consentFor, setConsentFor] = useState(null);
  const [ended, setEnded] = useState(null);
  const online = useOnline();
  const install = useInstall();
  const latest = useRef(device);
  latest.current = device;

  // Saves first, then shows: the screen never shows an answer the device has not kept.
  const commit = useCallback(next => {
    try {
      saveDevice(storage, memberId, next);
    } catch {
      setStoreError(FULL);
      return false;
    }
    setStoreError(null);
    latest.current = next;
    setDevice(next);
    return true;
  }, [storage, memberId]);

  const busy = useRef(false);
  const send = useCallback(async () => {
    if (busy.current) return;
    busy.current = true; setSyncing(true); setSyncError(null);
    try {
      await syncAll(api, () => latest.current, commit);
    } catch (e) { setSyncError(e); } finally { busy.current = false; setSyncing(false); }
  }, [api, commit]);

  const refresh = useCallback(async () => {
    setLoadError(null);
    try {
      commit(withAssignments(latest.current, await api.assignments()));
    } catch (e) { setLoadError(e); }
  }, [api, commit]);

  useEffect(() => {
    if (!online) return;
    // When the tablet opens online or comes back online.
    refresh().then(send);
  }, [online]);

  const current = device.current;
  if (current) {
    return <Interview current={current} onChange={test => commit(updateCurrent(latest.current, test))} storeError={storeError}
      onEnd={test => {
        const finished = finishCurrent(updateCurrent(latest.current, test));
        if (commit(finished)) {
          setEnded({ status: test.ended.status, surveyName: current.surveyName, surveyId: current.surveyId });
          if (online) send();
        }
      }}
      onStop={() => { if (confirm('Stop this interview? Its answers are removed from this tablet and nothing is sent.')) commit(abandonCurrent(latest.current)); }} />;
  }
  if (consentFor) {
    return <Consent assignment={consentFor} storeError={storeError} onCancel={() => setConsentFor(null)}
      onStart={async gps => {
        const location = gps ? await locate() : null;
        const begun = beginInterview(latest.current, consentFor, { gps, location });
        // A survey whose rules end it before the first question is finished at once.
        const over = begun.current.test.ended;
        if (commit(over ? finishCurrent(begun) : begun)) {
          setConsentFor(null);
          setEnded(over ? { status: over.status, surveyName: consentFor.name, surveyId: consentFor.surveyId } : null);
        }
      }} />;
  }
  if (ended) {
    const again = device.assignments.find(a => a.surveyId === ended.surveyId && isOpen(a));
    return <section className="cice-panel cice-tablet-end" aria-live="polite">
      <p className="cice-eyebrow">{ended.surveyName}</p>
      <p><span className={`cice-chip cice-chip--${ended.status === 'complete' ? 'good' : 'hold'}`}>{END_LABELS[ended.status] || ended.status}</span></p>
      <h1 className="cice-title">Interview saved on this tablet</h1>
      <p>{online ? 'It is sent when the tablet syncs.' : 'It is sent the next time the tablet is online.'} Thank the respondent.</p>
      <div className="cice-form__actions">
        {again && <button type="button" className="cice-btn" onClick={() => setConsentFor(again)}>Next interview</button>}
        <button type="button" className="cice-btn cice-btn--quiet" onClick={() => setEnded(null)}>Back to my surveys</button>
      </div>
    </section>;
  }

  const state = syncState(device, { online, syncing, error: syncError });
  const pending = pendingOf(device);
  const rejected = rejectedOf(device);
  return <>
    <PageHeader eyebrow="Field tablet" title="My surveys"
      subtitle="Download your surveys while online. You can then interview with no connection; finished interviews are sent when the tablet is online."
      actions={install && <button type="button" className="cice-btn cice-btn--quiet" onClick={install}>Install on this tablet</button>} />

    <section className="cice-panel cice-sync" aria-label="Sync">
      <p className="cice-sync__state" role="status">
        <span className={`cice-chip cice-chip--${online ? 'good' : 'hold'}`}>{online ? 'Online' : 'Offline'}</span>
        <span>{state.text}</span>
      </p>
      <p className="cice-muted cice-sync__meta">
        {device.lastSyncAt ? `Last sync ${timeOf(device.lastSyncAt)}` : 'Not synced from this tablet yet'}
        {device.synced > 0 && ` · ${plural(device.synced, 'interview')} sent from this tablet`}
      </p>
      <div className="cice-form__actions">
        <button type="button" className="cice-btn" onClick={send} disabled={!online || syncing}>{syncing ? 'Sending…' : 'Send now'}</button>
        <button type="button" className="cice-btn cice-btn--quiet" onClick={refresh} disabled={!online || syncing}>Update surveys</button>
      </div>
      {storeError && <p className="cice-problem" role="alert">{storeError}</p>}
      {loadError && loadError.code !== 'offline' && <p className="cice-problem" role="alert">Surveys could not be updated: {messageFor(loadError)}</p>}
    </section>

    {!device.assignments.length && <section className="cice-panel cice-notice">
      <h2 className="cice-panel__title">No surveys on this tablet</h2>
      <p>{online ? 'You are not an interviewer on any live survey. Ask your field supervisor to add you.' : 'Connect to the internet once to download your surveys.'}</p>
    </section>}

    <ul className="cice-tablet-list">{device.assignments.map(assignment => {
      const open = isOpen(assignment);
      const waiting = pending.filter(item => item.surveyId === assignment.surveyId).length;
      const counts = localCounts(assignment, device);
      const full = (assignment.definition.quotas ?? []).filter(q => q.onFull === 'end' && Number.isInteger(q.target) && (counts[q.id] ?? 0) >= q.target);
      return <li key={assignment.surveyId} className="cice-panel cice-tablet-card">
        <div className="cice-tablet-card__head">
          <h2 className="cice-panel__title">{assignment.name}</h2>
          <span className={`cice-chip cice-chip--${open ? 'good' : 'neutral'}`}>{open ? 'Open' : 'Closed'}</span>
        </div>
        <p className="cice-muted">Version {assignment.version}{assignment.closes && ` · closes ${formatDate(assignment.closes)}`}{waiting > 0 && ` · ${waiting} waiting to send`}</p>
        {full.length > 0 && <p className="cice-tablet-card__quota">Full: {full.map(q => q.label || q.id).join(', ')}. Respondents in {full.length === 1 ? 'this group end' : 'these groups end'} as over quota.</p>}
        <button type="button" className="cice-btn" disabled={!open} onClick={() => { setEnded(null); setConsentFor(assignment); }}>Start interview</button>
      </li>;
    })}</ul>

    {rejected.length > 0 && <section className="cice-panel" aria-labelledby="rejected-title">
      <h2 id="rejected-title" className="cice-panel__title">Not accepted by the server</h2>
      <p className="cice-muted">These interviews are still on this tablet. Show them to your field supervisor before you remove one.</p>
      <ul className="cice-rejected">{rejected.map(item => <li key={item.uuid} className="cice-rejected__item">
        <span><strong>{item.surveyName}</strong> <span className="cice-muted">ended {timeOf(item.endedAt)}</span></span>
        <span>{item.message}</span>
        {item.problems?.length > 0 && <ul className="cice-muted">{item.problems.slice(0, 3).map((p, i) => <li key={i}>{p.message}</li>)}</ul>}
        <span className="cice-form__actions">
          <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={() => commit(retryRejected(latest.current, item.uuid))}>Send again</button>
          <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={() => {
            if (confirm('Remove this interview from the tablet? Its answers are lost.')) commit(removeInterview(latest.current, item.uuid));
          }}>Remove</button>
        </span>
      </li>)}</ul>
    </section>}
  </>;
}

// Best effort: no location after 10 seconds, or a refusal, still starts the interview.
function locate() {
  return new Promise(resolve => {
    if (!navigator.geolocation) { resolve(null); return; }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
      () => resolve(null), { timeout: 10_000, maximumAge: 60_000 });
  });
}

function Consent({ assignment, onStart, onCancel, storeError }) {
  const consent = assignment.definition.consent ?? {};
  const [gps, setGps] = useState(false);
  const [starting, setStarting] = useState(false);
  return <section className="cice-panel cice-respondent cice-tablet-interview" aria-labelledby="consent-title">
    <p className="cice-eyebrow">{assignment.name}</p>
    <h1 className="cice-respondent__question" id="consent-title">Before we start</h1>
    <p className="cice-respondent__consent">{consent.text}</p>
    {consent.gps && <label className="cice-option"><input type="checkbox" checked={gps} onChange={event => setGps(event.target.checked)} />
      <span>The respondent agrees that this tablet records where the interview takes place.</span></label>}
    {storeError && <p className="cice-problem" role="alert">{storeError}</p>}
    <div className="cice-form__actions">
      <button type="button" className="cice-btn" disabled={starting} onClick={async () => { setStarting(true); try { await onStart(gps); } finally { setStarting(false); } }}>
        {starting ? 'Starting…' : 'The respondent agrees: start'}</button>
      <button type="button" className="cice-btn cice-btn--quiet" onClick={onCancel}>Does not agree</button>
    </div>
  </section>;
}

function Interview({ current, onChange, onEnd, onStop, storeError }) {
  const { definition: def, test, counts } = current;
  const [issue, setIssue] = useState(null);
  const question = def.questions.find(q => q.id === test.current?.questionId);
  const value = test.current ? answerOf(def, test.answers, test.current) : undefined;
  const guard = action => () => {
    try { setIssue(null); action(); } catch (e) { setIssue(`This question could not be shown: ${e.message} Stop the interview and tell your field supervisor.`); }
  };
  const next = guard(() => {
    const problem = answerIssue(question, value);
    if (problem) { setIssue(problem); return; }
    const moved = nextStep(def, test, counts);
    if (moved.ended) onEnd(moved); else onChange(moved);
  });
  const back = guard(() => onChange(backStep(def, test)));
  let shown = null;
  try { shown = question && render(def, question.id, test.answers, test.current.iteration ?? undefined); } catch (e) { shown = { error: e.message }; }
  const name = question ? `tablet-${question.id}-${test.current.iteration ?? 'x'}` : 'tablet';
  const loop = test.current && test.current.iteration !== null ? iterationName(def, test.current) : '';
  return <section className="cice-panel cice-respondent cice-tablet-interview" aria-live="polite">
    <p className="cice-respondent__meta">
      <span className="cice-eyebrow">{current.surveyName}</span>
      <span className="cice-muted">Question {test.history.length + 1}</span>
      {loop && <span className="cice-chip cice-chip--neutral">{loop}</span>}
    </p>
    {shown?.error && <p className="cice-problem" role="alert">This question could not be shown: {shown.error}</p>}
    {question && shown && !shown.error && <>
      <h1 className="cice-respondent__question" id={`${name}-text`}>{shown.text}</h1>
      <Answer question={question} shown={shown} value={value} name={name}
        onAnswer={answer => { setIssue(null); onChange({ ...test, answers: withAnswer(def, test.answers, test.current, answer) }); }} />
    </>}
    {issue && <p className="cice-problem cice-respondent__issue" role="alert">{issue}</p>}
    {storeError && <p className="cice-problem" role="alert">{storeError}</p>}
    <div className="cice-form__actions cice-respondent__nav">
      <button type="button" className="cice-btn cice-btn--quiet" onClick={onStop}>Stop interview</button>
      <button type="button" className="cice-btn cice-btn--quiet" onClick={back} disabled={!test.history.length}>Back</button>
      <button type="button" className="cice-btn" onClick={next}>Next</button>
    </div>
  </section>;
}
