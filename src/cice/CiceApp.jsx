// The CICE survey platform shell: role navigation from GET /me, then one screen per path.
// The portal mounts it at /portal/indago/surveys with the real API; /demo/surveys mounts it on fixtures.
import React, { useCallback, useEffect, useState } from 'react';
import { BASE, ROLE_LABELS, can, navFor, rolesOf, routeOf } from './nav.mjs';
import SurveyList from './screens/SurveyList.jsx';
import NewSurvey from './screens/NewSurvey.jsx';
import SurveyDetail from './screens/SurveyDetail.jsx';
import Builder from './screens/Builder.jsx';
import Tablet from './screens/Tablet.jsx';
import Exports from './screens/Exports.jsx';
import Results from './screens/Results.jsx';
import ClientDashboard from './screens/ClientDashboard.jsx';
import { forgetMe, rememberMe, rememberedMe } from './tablet.mjs';
import { offerTabletApp } from './pwa.mjs';
import { Notice, messageFor } from './screens/parts.jsx';
import './cice.css';

const COMING = {
  fieldwork: 'Supervisors will follow interviews, quotas and devices here. This screen arrives in a later update.',
  members: 'Admins will invite people and set their roles here. This screen arrives in a later update.',
  clients: 'Admins will add clients and their brand here. This screen arrives in a later update.',
};

// `storage` keeps the field tablet's surveys and interviews (localStorage on a real tablet). With no connection,
// an interviewer who signed in on this device before opens the tablet from what was kept; nothing else works offline.
export default function CiceApp({ api, base = BASE, onSignOut, preview = false, roleSwitch = null, storage = globalThis.localStorage }) {
  const [me, setMe] = useState(null);
  const [error, setError] = useState(null);
  const [path, setPath] = useState(() => location.pathname);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let active = true;
    setMe(null); setError(null);
    api.me().then(result => {
      if (!active) return;
      try { if (storage) rememberMe(storage, result); } catch { /* A device that cannot store only loses offline opening. */ }
      setMe(result);
    }).catch(e => {
      if (!active) return;
      const kept = e.code === 'offline' && storage ? rememberedMe(storage) : null;
      if (storage && ['sign_in', 'forbidden'].includes(e.code)) forgetMe(storage);
      if (kept) setMe({ ...kept, offline: true }); else setError(e);
    });
    return () => { active = false; };
  }, [api, storage]);

  // The installable app is the interviewer's tablet, on the portal only (the demo has no service worker).
  const interviewer = Boolean(me?.memberships?.some(m => m.role === 'interviewer'));
  useEffect(() => { if (interviewer && base === BASE) offerTabletApp(); }, [interviewer, base]);

  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  const go = useCallback(relative => {
    const next = base + relative;
    if (next !== location.pathname) history.pushState(null, '', next + location.search);
    setPath(next);
    setMenuOpen(false);
    scrollTo?.(0, 0);
  }, [base]);

  if (error) {
    return <main className="cice cice-state" role="alert">
      <p className="cice-eyebrow">Indago survey platform</p>
      <h1>{error.code === 'forbidden' ? 'No survey invitation' : 'Surveys are not available'}</h1>
      <p>{messageFor(error)}</p>
      {error.code === 'offline' && <button type="button" className="cice-btn" onClick={() => location.reload()}>Try again</button>}
      {onSignOut && ['forbidden', 'sign_in'].includes(error.code) && <button type="button" className="cice-btn cice-btn--quiet" onClick={onSignOut}>Sign out</button>}
    </main>;
  }
  if (!me) return <main className="cice cice-state" aria-busy="true"><p>Checking your invitation…</p></main>;

  const nav = navFor(me);
  if (!nav.length) {
    return <main className="cice cice-state" role="alert">
      <p className="cice-eyebrow">Indago survey platform</p>
      <h1>No survey role yet</h1>
      <p>Your account has no survey role. Ask your Indago admin to give you one.</p>
    </main>;
  }
  let route = routeOf(path, base);
  // A member who cannot read the survey list lands on their own first screen instead.
  if (['surveys', 'new', 'survey', 'build'].includes(route.screen) && !can(me, 'readSurveys')) route = { screen: nav[0].id };
  if (route.screen === 'new' && !can(me, 'createSurvey')) route = { screen: 'surveys' };
  const current = nav.find(item => item.id === route.screen) || (['new', 'survey', 'build'].includes(route.screen) ? nav.find(item => item.id === 'surveys') : null);
  const roles = rolesOf(me);
  const signOut = onSignOut && (() => { if (storage) forgetMe(storage); onSignOut(); });

  return <div className="cice cice-shell" data-menu={menuOpen ? 'open' : 'closed'}>
    <a className="cice-skip" href="#cice-main">Skip to content</a>
    <header className="cice-topbar">
      <button type="button" className="cice-menu" aria-expanded={menuOpen} aria-controls="cice-sidebar" onClick={() => setMenuOpen(open => !open)}>Menu</button>
      <span className="cice-wordmark">Indago</span>
      {preview && <span className="cice-chip cice-chip--hold">Invented data</span>}
      {me.offline && <span className="cice-chip cice-chip--hold">Offline</span>}
    </header>
    <nav id="cice-sidebar" className="cice-sidebar" aria-label="Survey platform">
      <div className="cice-sidebar__brand">
        <span className="cice-wordmark">Indago</span>
        <span className="cice-sidebar__product">Survey platform</span>
      </div>
      <p className="cice-sidebar__label">Work</p>
      <ul className="cice-sidebar__items">
        {nav.map(item => <li key={item.id}>
          <a className="cice-sidebar__item" href={base + item.path} aria-current={current?.id === item.id ? 'page' : undefined}
            onClick={event => { event.preventDefault(); go(item.path); }}>
            {item.label}{!item.ready && <span className="cice-soon">Coming next</span>}
          </a>
        </li>)}
      </ul>
      <div className="cice-sidebar__footer">
        <p className="cice-sidebar__who">{me.name}</p>
        <p className="cice-sidebar__role">{roles.map(role => ROLE_LABELS[role]).join(', ')}</p>
        {roleSwitch}
        {signOut && !me.offline && <button type="button" className="cice-btn cice-btn--quiet cice-btn--sm" onClick={signOut}>Sign out</button>}
      </div>
    </nav>
    <main id="cice-main" className="cice-main" tabIndex={-1}>
      {preview && <p className="cice-preview-note">Preview on invented data. No survey, client or answer here is real.</p>}
      {route.screen === 'surveys' && <SurveyList api={api} me={me} go={go} base={base} />}
      {route.screen === 'new' && <NewSurvey api={api} go={go} base={base} />}
      {route.screen === 'survey' && <SurveyDetail api={api} me={me} id={route.id} go={go} base={base} />}
      {route.screen === 'build' && <Builder api={api} me={me} id={route.id} go={go} base={base} />}
      {route.screen === 'exports' && current && <Exports api={api} />}
      {route.screen === 'results' && current && <Results api={api} me={me} base={base} />}
      {route.screen === 'dashboard' && current && <ClientDashboard api={api} />}
      {route.screen === 'tablet' && current && (storage
        ? <Tablet api={api} me={me} storage={storage} />
        : <Notice title="Field tablet">This browser cannot keep interviews on the device. Use Chrome, Edge or Safari with private browsing off.</Notice>)}
      {current && !current.ready && <Notice title={current.label}>{COMING[current.id]}</Notice>}
    </main>
  </div>;
}
