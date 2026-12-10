// Web links and QR codes for one survey (admins and researchers): make open or single-use links, copy them,
// print a QR code, download a batch for a mailing list, and switch a link off. The server makes every token.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { qrMatrix, qrPath, qrSvg, qrViewBox } from '../qr.mjs';
import { checkNewLinks, groupLinks, linksCsv } from '../weblink.mjs';
import { messageFor } from './parts.jsx';

const KIND = { open: 'Open link', single_use: 'Single-use' };
const CHANNEL = { web: 'Web link', qr: 'QR code' };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fileName = text => text.trim().replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'survey-link';

function download(name, type, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export default function Links({ api, survey }) {
  const [links, setLinks] = useState(null);
  const [error, setError] = useState(null);
  const [adding, setAdding] = useState(false);
  const closed = survey.status === 'closed';

  const load = useCallback(() => api.links(survey.id).then(setLinks, setError), [api, survey.id]);
  useEffect(() => { setLinks(null); setError(null); load(); }, [load]);

  const groups = useMemo(() => groupLinks(links || []), [links]);
  const replace = updated => setLinks(current => current.map(link => (link.id === updated.id ? updated : link)));

  return <section className="cice-panel" aria-labelledby="survey-links">
    <div className="cice-links__head">
      <h2 id="survey-links" className="cice-panel__title">Web links and QR codes</h2>
      {!closed && !adding && <button type="button" className="cice-btn cice-btn--sm" onClick={() => setAdding(true)}>Make a link</button>}
    </div>
    <p className="cice-muted">Respondents answer on their own phone or computer, with no sign-in. Each one agrees to the consent text first.
      {survey.status === 'draft' && ' Links open once the survey is launched.'}
      {closed && ' This survey is closed, so its links no longer open.'}</p>
    {adding && <NewLinks api={api} survey={survey} onDone={() => { setAdding(false); load(); }} onCancel={() => setAdding(false)} />}
    {error && <p className="cice-alert" role="alert">{messageFor(error)}</p>}
    {!links && !error && <p className="cice-muted" aria-busy="true">Loading links…</p>}
    {links && !links.length && !adding && <p className="cice-empty">No links yet.</p>}
    {groups.length > 0 && <ul className="cice-links">
      {groups.map(group => group.kind === 'single_use'
        ? <Batch key={group.key} group={group} api={api} survey={survey} onChange={replace} closed={closed} />
        : <OneLink key={group.key} link={group.links[0]} api={api} survey={survey} onChange={replace} closed={closed} />)}
    </ul>}
  </section>;
}

function NewLinks({ api, survey, onDone, onCancel }) {
  const [form, setForm] = useState({ label: '', kind: 'open', channel: 'qr', count: '20' });
  const [problems, setProblems] = useState({});
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
  const invalid = key => problems[key] ? { 'aria-invalid': true, 'aria-describedby': `links-${key}-problem` } : {};

  async function submit(event) {
    event.preventDefault();
    const found = checkNewLinks(form);
    setProblems(found);
    if (Object.keys(found).length) return;
    setSaving(true); setError(null);
    try { await api.makeLinks(survey.id, form); onDone(); } catch (e) { setError(e); setSaving(false); }
  }

  return <form className="cice-form cice-links__new" onSubmit={submit} noValidate>
    {error && <p className="cice-alert" role="alert">{messageFor(error)}</p>}
    <label className="cice-field"><span>Label</span>
      <input value={form.label} onChange={set('label')} maxLength={200} placeholder="For example: Market Square lobby poster" {...invalid('label')} />
      {problems.label && <small className="cice-problem" id="links-label-problem">{problems.label}</small>}
    </label>
    <fieldset className="cice-fieldset"><legend>Who can answer</legend>
      <label className="cice-option"><input type="radio" name="links-kind" checked={form.kind === 'open'} onChange={() => setForm(f => ({ ...f, kind: 'open' }))} />
        <span>Open link: anyone with it, once from each phone or computer</span></label>
      <label className="cice-option"><input type="radio" name="links-kind" checked={form.kind === 'single_use'} onChange={() => setForm(f => ({ ...f, kind: 'single_use' }))} />
        <span>Single-use links: one answer per link, to send to a list of people</span></label>
    </fieldset>
    <div className="cice-form__row">
      <label className="cice-field"><span>Shared as</span>
        <select value={form.channel} onChange={set('channel')}><option value="qr">QR code (posters, receipts)</option><option value="web">Web link (email, SMS, chat)</option></select>
      </label>
      {form.kind === 'single_use' && <label className="cice-field"><span>How many links</span>
        <input inputMode="numeric" value={form.count} onChange={set('count')} {...invalid('count')} />
        {problems.count && <small className="cice-problem" id="links-count-problem">{problems.count}</small>}
      </label>}
    </div>
    <p className="cice-hint">Exports record whether each answer came from a tablet, a web link or a QR code.</p>
    <div className="cice-form__actions">
      <button className="cice-btn" disabled={saving}>{saving ? 'Making…' : form.kind === 'single_use' ? 'Make the links' : 'Make the link'}</button>
      <button type="button" className="cice-btn cice-btn--quiet" onClick={onCancel} disabled={saving}>Cancel</button>
    </div>
  </form>;
}

function useToggle(api, survey, onChange) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const toggle = async link => {
    setBusy(true); setError(null);
    try { onChange(await api.setLinkActive(survey.id, link.id, !link.active)); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return { busy, error, toggle };
}

function Chips({ link }) {
  return <>
    <span className="cice-chip cice-chip--neutral">{CHANNEL[link.channel] || link.channel}</span>
    <span className="cice-chip cice-chip--neutral">{KIND[link.kind] || link.kind}</span>
    {!link.active && <span className="cice-chip cice-chip--hold">Switched off</span>}
  </>;
}

function OneLink({ link, api, survey, onChange, closed }) {
  const { busy, error, toggle } = useToggle(api, survey, onChange);
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(link.channel === 'qr');
  const copy = async () => {
    try { await navigator.clipboard.writeText(link.url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); }
  };
  return <li className="cice-link">
    <div className="cice-link__main">
      <p className="cice-link__label">{link.label} <Chips link={link} /></p>
      <p className="cice-link__url"><code className="cice-mono">{link.url}</code></p>
      <p className="cice-muted cice-link__meta">{plural(link.responses ?? 0, 'answer')} received</p>
      <div className="cice-form__actions">
        <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
        <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" aria-expanded={showQr} onClick={() => setShowQr(open => !open)}>{showQr ? 'Hide QR code' : 'Show QR code'}</button>
        {!closed && <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" disabled={busy} onClick={() => toggle(link)}>{link.active ? 'Switch off' : 'Switch on'}</button>}
      </div>
      <span className="cice-visually-hidden" role="status">{copied ? 'Link copied' : ''}</span>
      {error && <p className="cice-problem" role="alert">{messageFor(error)}</p>}
    </div>
    {showQr && <figure className="cice-qr">
      <QrCode text={link.url} label={`QR code for ${link.label}`} />
      <figcaption><button type="button" className="cice-btn cice-btn--quiet cice-btn--sm"
        onClick={() => download(`${fileName(link.label)}-qr.svg`, 'image/svg+xml', qrSvg(link.url))}>Download for print (SVG)</button></figcaption>
    </figure>}
  </li>;
}

function Batch({ group, api, survey, onChange, closed }) {
  const [open, setOpen] = useState(false);
  const { busy, error, toggle } = useToggle(api, survey, onChange);
  const answered = group.links.filter(link => (link.responses ?? 0) > 0).length;
  const off = group.links.filter(link => !link.active).length;
  return <li className="cice-link">
    <div className="cice-link__main">
      <p className="cice-link__label">{group.label} <Chips link={{ ...group, active: true }} /></p>
      <p className="cice-muted cice-link__meta">{plural(group.links.length, 'link')}, {answered} answered{off ? `, ${off} switched off` : ''}</p>
      <div className="cice-form__actions">
        <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm"
          onClick={() => download(`${fileName(group.label)}-links.csv`, 'text/csv', linksCsv(group.links))}>Download the list (CSV)</button>
        <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Hide links' : 'Show links'}</button>
      </div>
      {error && <p className="cice-problem" role="alert">{messageFor(error)}</p>}
      {open && <ol className="cice-link__batch">{group.links.map(link => <li key={link.id}>
        <code className="cice-mono">{link.url}</code>
        <span className="cice-muted">{link.responses ? 'Answered' : 'Not answered'}{link.active ? '' : ', switched off'}</span>
        {!closed && <button type="button" className="cice-linkish" disabled={busy} onClick={() => toggle(link)}>{link.active ? 'Switch off' : 'Switch on'}</button>}
      </li>)}</ol>}
    </div>
  </li>;
}

export function QrCode({ text, label }) {
  const matrix = useMemo(() => qrMatrix(text), [text]);
  return <svg className="cice-qr__code" viewBox={qrViewBox(matrix)} role="img" aria-label={label} shapeRendering="crispEdges">
    <rect width="100%" height="100%" fill="#fff" /><path fill="#000" d={qrPath(matrix)} />
  </svg>;
}
