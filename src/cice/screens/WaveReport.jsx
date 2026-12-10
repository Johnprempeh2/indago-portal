// Wave report on the Results screen (GRE-8103): review the newest version's report with today's numbers, sign it off
// for the client, and copy the client's link. Signing freezes the report as client viewers see it (complementary holds
// included); signing again replaces it; withdrawing takes it away from clients. Admins and researchers sign;
// supervisors see the status and can review. The server checks every role and the version.
import React, { useEffect, useState } from 'react';
import { fileNameOf } from '../exports.mjs';
import { formatDate, messageFor, saveBlob } from './parts.jsx';

const REPORT_FORMATS = [{ id: 'pptx', label: 'PowerPoint' }, { id: 'pdf', label: 'PDF' }];
const plural = (n, word) => `${n.toLocaleString('en-GB')} ${word}${n === 1 ? '' : 's'}`;

export function stateOf(status) {
  if (!status?.signedOff) return 'unsigned';
  return status.signedOff.version === status.latestVersion ? 'signed' : 'outdated';
}

const CHIPS = {
  unsigned: { label: 'Not signed off', tone: 'neutral' },
  signed: { label: 'Signed off', tone: 'good' },
  outdated: { label: 'Older version signed', tone: 'hold' },
};

export default function WaveReport({ api, survey, canSign, clientLink, saveFile = saveBlob }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    setStatus(null); setError(null); setConfirming(null);
    api.reportStatus(survey.id).then(result => { if (active) setStatus(result); }, e => { if (active) setError(e); });
    return () => { active = false; };
  }, [api, survey.id]);

  async function run(name, work) {
    setBusy(name); setError(null);
    try { await work(); } catch (e) {
      setError(e);
      // Someone launched a newer version (stale) or withdrew it first (not_signed_off): show the status as it is now.
      if (['stale', 'not_signed_off'].includes(e.code)) setStatus(await api.reportStatus(survey.id).catch(() => status));
    } finally { setBusy(null); setConfirming(null); }
  }
  const download = format => run(format, async () => {
    const { blob, disposition } = await api.report(survey.id, format);
    saveFile(fileNameOf(disposition, `${survey.name} ${survey.wave} report v${status.latestVersion}.${format}`), blob);
  });
  const signOff = () => run('sign', async () => setStatus(await api.signOff(survey.id, status.latestVersion)));
  const withdraw = () => run('withdraw', async () => setStatus(await api.withdrawSignOff(survey.id)));
  const copy = async () => {
    try { await navigator.clipboard.writeText(clientLink); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); }
  };

  const head = <>
    <p className="cice-eyebrow">Wave report</p>
    <h2 id="wave-report-title" className="cice-panel__title">{survey.wave} report</h2>
  </>;
  if (!status) {
    return <section className="cice-panel cice-report" aria-labelledby="wave-report-title">{head}
      {error ? <p className="cice-alert" role="alert">{messageFor(error)}</p> : <p aria-busy="true">Loading the report's status…</p>}
    </section>;
  }

  const state = stateOf(status);
  const signed = status.signedOff;
  const latest = status.latestVersion;
  const chip = CHIPS[state];
  const errorText = error?.code === 'stale' ? `Version ${latest} is now the newest. Review its report, then sign it off.`
    : error?.code === 'not_signed_off' ? 'This report was already withdrawn.' : messageFor(error);

  return <section className="cice-panel cice-report" aria-labelledby="wave-report-title">
    <div className="cice-report__head">
      <div>{head}</div>
      <span className={`cice-chip cice-chip--${chip.tone}`}>{chip.label}</span>
    </div>

    <div className="cice-report__steps">
      <div className="cice-report__step">
        <h3 className="cice-report__label">1. Review</h3>
        <p className="cice-muted">The report of version {latest} with today's numbers, held groups included. Check it before you sign it off.</p>
        <div className="cice-form__actions">
          {REPORT_FORMATS.map(format => <button key={format.id} type="button" className="cice-btn cice-btn--quiet" disabled={Boolean(busy)}
            onClick={() => download(format.id)}>{busy === format.id ? 'Downloading…' : `Download ${format.label}`}</button>)}
        </div>
      </div>

      <div className="cice-report__step">
        <h3 className="cice-report__label">2. Sign off</h3>
        {state === 'unsigned' && <p className="cice-muted">The client sees no report until it is signed off.</p>}
        {signed && <p>Version {signed.version} signed off{signed.by ? ` by ${signed.by}` : ''} on {formatDate(signed.at)}, on {plural(signed.base ?? 0, 'response')}.
          {' '}The client gets this report as signed; later interviews do not change it.</p>}
        {state === 'outdated' && <p className="cice-muted">Version {latest} is now the newest. The client keeps the version {signed.version} report until you sign off version {latest}.</p>}
        {canSign && <div className="cice-form__actions">
          <button type="button" className="cice-btn" disabled={Boolean(busy)} onClick={() => setConfirming('sign')}>
            {state === 'signed' ? 'Sign off again' : `Sign off version ${latest}`}</button>
          {signed && <button type="button" className="cice-btn cice-btn--quiet cice-btn--danger" disabled={Boolean(busy)} onClick={() => setConfirming('withdraw')}>Withdraw sign-off</button>}
        </div>}
        {!canSign && <p className="cice-caption">Admins and researchers sign off reports.</p>}
      </div>

      <div className="cice-report__step">
        <h3 className="cice-report__label">3. Send the client link</h3>
        {signed ? <>
          <p className="cice-muted">Client viewers of this client open their dashboard and this report here after they sign in. It opens for no one else.</p>
          <p className="cice-report__link"><code className="cice-mono">{clientLink}</code></p>
          <div className="cice-form__actions">
            <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
          </div>
          <span className="cice-visually-hidden" role="status">{copied ? 'Link copied' : ''}</span>
        </> : <p className="cice-muted">The link to send opens here once the report is signed off.</p>}
      </div>
    </div>

    {confirming === 'sign' && <div className="cice-confirm cice-report__confirm" role="alertdialog" aria-labelledby="sign-title" aria-describedby="sign-text">
      <h3 id="sign-title" className="cice-panel__title">Sign off the version {latest} report?</h3>
      <p id="sign-text">The report is frozen with today's numbers{signed ? ' and replaces the one signed before' : ''}. The client can then download it as PowerPoint or PDF.</p>
      <div className="cice-form__actions">
        <button type="button" className="cice-btn" disabled={Boolean(busy)} onClick={signOff}>{busy === 'sign' ? 'Signing off…' : 'Sign off'}</button>
        <button type="button" className="cice-btn cice-btn--quiet" disabled={Boolean(busy)} onClick={() => setConfirming(null)}>Not yet</button>
      </div>
    </div>}
    {confirming === 'withdraw' && <div className="cice-confirm cice-report__confirm" role="alertdialog" aria-labelledby="withdraw-title" aria-describedby="withdraw-text">
      <h3 id="withdraw-title" className="cice-panel__title">Withdraw the sign-off?</h3>
      <p id="withdraw-text">The client can no longer download the version {signed.version} report until you sign one off again.</p>
      <div className="cice-form__actions">
        <button type="button" className="cice-btn cice-btn--quiet cice-btn--danger" disabled={Boolean(busy)} onClick={withdraw}>{busy === 'withdraw' ? 'Withdrawing…' : 'Withdraw'}</button>
        <button type="button" className="cice-btn cice-btn--quiet" disabled={Boolean(busy)} onClick={() => setConfirming(null)}>Keep it signed</button>
      </div>
    </div>}
    {error && <p className="cice-alert" role="alert">{errorText}</p>}
  </section>;
}
