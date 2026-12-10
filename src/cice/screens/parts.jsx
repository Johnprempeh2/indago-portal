// Small shared pieces of the CICE screens.
import React from 'react';

const ERROR_TEXT = {
  sign_in: 'Your sign-in has ended. Sign in again to open your surveys.',
  open_access: 'Surveys need invited sign-in. They are closed while the portal is in open access.',
  forbidden: 'This account is signed in, but is not invited to the survey platform. Ask your Indago admin for an invitation.',
  offline: 'The survey service could not be reached. Check your connection and try again.',
};

export function messageFor(error) {
  return ERROR_TEXT[error?.code] || error?.message || 'Something went wrong. Reload and try again.';
}

export const STATUS = {
  draft: { label: 'Draft', tone: 'hold' },
  live: { label: 'Live', tone: 'good' },
  closed: { label: 'Closed', tone: 'neutral' },
};

export function StatusChip({ status }) {
  const entry = STATUS[status] || { label: status, tone: 'neutral' };
  return <span className={`cice-chip cice-chip--${entry.tone}`}>{entry.label}</span>;
}

export function Notice({ title, children }) {
  return <section className="cice-panel cice-notice"><h1 className="cice-title">{title}</h1><p>{children}</p></section>;
}

export function PageHeader({ eyebrow, title, subtitle, actions }) {
  return <header className="cice-page-header">
    <div>
      {eyebrow && <p className="cice-eyebrow">{eyebrow}</p>}
      <h1 className="cice-title">{title}</h1>
      {subtitle && <p className="cice-subtitle">{subtitle}</p>}
    </div>
    {actions && <div className="cice-page-header__actions">{actions}</div>}
  </header>;
}

// An in-app link: a real href for new tabs and screen readers, client-side navigation on click.
export function Link({ to, base, go, className, children }) {
  return <a className={className} href={base + to} onClick={event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault(); go(to);
  }}>{children}</a>;
}

// Hands a downloaded file to the browser to save.
export function saveBlob(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function formatDate(value) {
  if (!value) return '';
  const date = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function progressText(survey) {
  const achieved = (survey.achieved ?? 0).toLocaleString('en-GB');
  return survey.target ? `${achieved} of ${survey.target.toLocaleString('en-GB')}` : `${achieved} responses`;
}
