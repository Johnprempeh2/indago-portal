// Exports (admins, researchers and field supervisors): ask the server for a CSV or SPSS file of a launched survey's
// finished interviews, wait while it is built in the background, then download it. The server checks who may export
// which survey, and records every export and download in the audit log.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FORMATS, checkExport, exportRequest, exportableSurveys, fileNameOf, keepExports, keptExports, keptUntilText, pollDelay, versionText } from '../exports.mjs';
import { PageHeader, messageFor, saveBlob } from './parts.jsx';

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const timeText = value => (value ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

// `delayFor` and `saveFile` are only swapped by the tests.
export default function Exports({ api, storage = globalThis.sessionStorage, delayFor = pollDelay, saveFile = saveBlob }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  // Each export: what the server last said, plus `seenAt` (when this screen started waiting for it).
  const [items, setItems] = useState(() => keptExports(storage).map(item => ({ ...item, status: 'checking', seenAt: Date.now() })));

  useEffect(() => {
    let active = true;
    Promise.all([api.surveys(), api.clients()])
      .then(([surveys, clients]) => { if (active) setData({ surveys, clients }); })
      .catch(e => { if (active) setError(e); });
    return () => { active = false; };
  }, [api]);

  useEffect(() => { keepExports(storage, items); }, [storage, items]);

  // Ask about every export still being built, sooner for new ones.
  const waiting = items.filter(item => item.status === 'building' || item.status === 'checking');
  const waitKey = waiting.map(item => `${item.id}:${item.checks || 0}`).join(',');
  useEffect(() => {
    if (!waiting.length) return undefined;
    const now = Date.now();
    const delay = Math.min(...waiting.map(item => (item.status === 'checking' ? 0 : delayFor(now - item.seenAt))));
    const timer = setTimeout(() => {
      for (const item of waiting) {
        api.exportStatus(item.id).then(result => update(item.id, { ...result, pollError: null }), e => update(item.id, ['not_found', 'forbidden'].includes(e.code)
          ? { status: 'failed', error: e.code === 'not_found' ? 'This export is no longer available. Start it again.' : messageFor(e) }
          : { status: item.status === 'checking' ? 'building' : item.status, pollError: messageFor(e) }));
      }
    }, delay);
    return () => clearTimeout(timer);
  }, [api, waitKey]); // eslint-disable-line react-hooks/exhaustive-deps

  function update(id, change) {
    setItems(current => current.map(item => (item.id === id ? { ...item, ...change, checks: (item.checks || 0) + 1 } : item)));
  }

  async function start(surveyId, body) {
    const { exportId } = await api.startExport(surveyId, body);
    setItems(current => [{ id: exportId, surveyId, format: body.format, labels: body.labels, version: body.version ?? null,
      status: 'building', seenAt: Date.now(), createdAt: new Date().toISOString() }, ...current.filter(item => item.id !== exportId)]);
  }

  const header = <PageHeader eyebrow="Exports" title="Export answers"
    subtitle="Finished interviews from tablets, web links and QR codes, one row per respondent. Unfinished answers are left out." />;
  if (error) return <>{header}<p className="cice-alert" role="alert">{messageFor(error)}</p></>;
  if (!data) return <>{header}<p className="cice-panel" aria-busy="true">Loading surveys…</p></>;

  const surveys = exportableSurveys(data.surveys);
  const names = new Map(data.surveys.map(survey => [survey.id, survey.name]));
  return <>
    {header}
    <div className="cice-grid cice-exports">
      {surveys.length
        ? <NewExport surveys={surveys} clients={data.clients} onStart={start} />
        : <section className="cice-panel cice-empty"><h2>Nothing to export yet</h2><p>Launch a survey first. Its finished interviews can then be exported here.</p></section>}
      <section className="cice-panel" aria-labelledby="export-list">
        <h2 id="export-list" className="cice-panel__title">Your exports</h2>
        <p className="cice-muted">Files are built on the server, so you can carry on working. Each file is kept for 30 days, then deleted. This list stays while this browser tab is open. Every export and download is recorded.</p>
        {items.length
          ? <ul className="cice-links">{items.map(item => <ExportItem key={item.id} item={item} name={names.get(item.surveyId)} api={api} saveFile={saveFile}
              onExpired={e => update(item.id, { status: 'expired', error: e.message })}
              onRetry={() => start(item.surveyId, { format: item.format, labels: item.labels, ...(item.version ? { version: item.version } : {}) })} />)}</ul>
          : <p className="cice-empty">No exports yet.</p>}
      </section>
    </div>
  </>;
}

function NewExport({ surveys, clients, onStart }) {
  const [form, setForm] = useState({ surveyId: surveys[0].id, version: '', format: 'csv', labels: 'codes' });
  const [problems, setProblems] = useState({});
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const survey = surveys.find(item => item.id === form.surveyId);
  const groups = useMemo(() => {
    const byClient = new Map();
    for (const item of surveys) {
      const client = clients.find(entry => entry.id === item.clientId)?.name || 'Unknown client';
      byClient.set(client, [...(byClient.get(client) || []), item]);
    }
    return [...byClient.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [surveys, clients]);
  const set = (key, value) => setForm(current => ({ ...current, [key]: value, ...(key === 'surveyId' ? { version: '' } : {}) }));
  const invalid = key => problems[key] ? { 'aria-invalid': true, 'aria-describedby': `export-${key}-problem` } : {};
  const problem = key => problems[key] && <small className="cice-problem" id={`export-${key}-problem`}>{problems[key]}</small>;

  async function submit(event) {
    event.preventDefault();
    const found = checkExport(form, surveys);
    setProblems(found);
    if (Object.keys(found).length) return;
    setSaving(true); setError(null);
    try { await onStart(form.surveyId, exportRequest(form)); } catch (e) { setError(e); } finally { setSaving(false); }
  }

  return <section className="cice-panel" aria-labelledby="new-export">
    <h2 id="new-export" className="cice-panel__title">New export</h2>
    <form className="cice-form" onSubmit={submit} noValidate>
      {error && <p className="cice-alert" role="alert">{messageFor(error)}</p>}
      <div className="cice-form__row">
        <label className="cice-field"><span>Survey</span>
          <select value={form.surveyId} onChange={event => set('surveyId', event.target.value)} {...invalid('surveyId')}>
            {groups.map(([client, items]) => <optgroup key={client} label={client}>
              {items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </optgroup>)}
          </select>
          {problem('surveyId')}
        </label>
        <label className="cice-field"><span>Versions</span>
          <select value={form.version} onChange={event => set('version', event.target.value)} {...invalid('version')}>
            <option value="">{survey.currentVersion > 1 ? `Every version (1 to ${survey.currentVersion})` : 'Every version'}</option>
            {Array.from({ length: survey.currentVersion }, (_, i) => survey.currentVersion - i).map(n => <option key={n} value={String(n)}>Version {n} only</option>)}
          </select>
          {problem('version')}
        </label>
      </div>
      {survey.currentVersion > 1 && !form.version && <p className="cice-hint">With every version, the columns follow the newest version's questions.</p>}
      <fieldset className="cice-fieldset"><legend>File</legend>
        {Object.entries(FORMATS).map(([format, entry]) => <label key={format} className="cice-option">
          <input type="radio" name="export-format" checked={form.format === format} onChange={() => set('format', format)} />
          <span>{entry.label}<small className="cice-option__hint">{entry.hint}</small></span>
        </label>)}
      </fieldset>
      {form.format === 'csv' && <fieldset className="cice-fieldset"><legend>Answers as</legend>
        <label className="cice-option"><input type="radio" name="export-labels" checked={form.labels === 'codes'} onChange={() => set('labels', 'codes')} />
          <span>Codes<small className="cice-option__hint">1, 2, 3: for analysis</small></span></label>
        <label className="cice-option"><input type="radio" name="export-labels" checked={form.labels === 'labels'} onChange={() => set('labels', 'labels')} />
          <span>Labels<small className="cice-option__hint">The answer text: easier to read</small></span></label>
      </fieldset>}
      <div className="cice-form__actions">
        <button className="cice-btn" disabled={saving}>{saving ? 'Starting…' : 'Start the export'}</button>
      </div>
    </form>
  </section>;
}

function ExportItem({ item, name, api, saveFile, onExpired, onRetry }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  async function download() {
    setBusy(true); setError(null); setDone(false);
    try {
      const { blob, disposition } = await api.exportFile(item.id);
      saveFile(fileNameOf(disposition, `survey-export.${item.format}`), blob);
      if (mounted.current) setDone(true);
    } catch (e) {
      // The file passed its keep date while this tab was open: show it as expired, with "Run again".
      if (e.code === 'expired') onExpired(e);
      else if (mounted.current) setError(e);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function retry() {
    setBusy(true); setError(null);
    try { await onRetry(); } catch (e) { if (mounted.current) setError(e); } finally { if (mounted.current) setBusy(false); }
  }

  const format = FORMATS[item.format]?.label || item.format;
  return <li className="cice-link cice-export" data-status={item.status}>
    <div className="cice-link__main">
      <p className="cice-link__label">{name || 'Survey'}
        {item.format && <span className="cice-chip cice-chip--neutral">{format}</span>}
        {item.format === 'csv' && <span className="cice-chip cice-chip--neutral">{item.labels === 'labels' ? 'Labels' : 'Codes'}</span>}
        {item.format && <span className="cice-chip cice-chip--neutral">{versionText(item.version)}</span>}
      </p>
      {item.createdAt && <p className="cice-muted cice-link__meta">Asked for {timeText(item.createdAt)}</p>}
      <div role="status">
        {(item.status === 'building' || item.status === 'checking') && <p className="cice-export__state">
          <span className="cice-chip cice-chip--hold">{item.status === 'checking' ? 'Checking' : 'Building'}</span> The file is being built. This page checks for it.</p>}
        {item.status === 'ready' && <p className="cice-export__state">
          <span className="cice-chip cice-chip--good">Ready</span> {plural(item.rows ?? 0, 'response')}{done ? '. Downloaded.' : ''}</p>}
        {item.status === 'expired' && <p className="cice-export__state">
          <span className="cice-chip cice-chip--neutral">Expired</span> {item.error || 'This export file was deleted. Run the export again.'}</p>}
      </div>
      {item.status === 'ready' && keptUntilText(item.expiresAt) && <p className="cice-muted cice-link__meta">{keptUntilText(item.expiresAt)}</p>}
      {item.pollError && item.status === 'building' && <p className="cice-problem">{item.pollError} Still trying.</p>}
      {item.status === 'failed' && <p className="cice-problem" role="alert">{item.error || 'The export stopped before it finished. Start it again.'}</p>}
      {error && <p className="cice-problem" role="alert">{messageFor(error)}</p>}
      <div className="cice-form__actions">
        {item.status === 'ready' && <button type="button" className="cice-btn cice-btn--sm" disabled={busy} onClick={download}>{busy ? 'Downloading…' : `Download ${format}`}</button>}
        {item.status === 'failed' && item.format && <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" disabled={busy} onClick={retry}>Start again</button>}
        {item.status === 'expired' && item.format && <button type="button" className="cice-btn cice-btn--sm" disabled={busy} onClick={retry}>Run again</button>}
      </div>
    </div>
  </li>;
}
