// Mounts the CICE shell in a DOM (happy-dom) on the invented fixtures, with fetch mocked in the
// shapes of "API shape draft 3". Checks role navigation, the survey list, creating a survey and the
// error states, with no React warnings.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Window } from 'happy-dom';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const ENTRY = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import CiceApp from '${join(here, 'CiceApp.jsx')}';
import { makeCiceApi } from '${join(here, 'api.mjs')}';
import { makeFixtureFetch } from '${join(here, 'fixtures.mjs')}';
export function mount(el, options = {}, props = {}) {
  const api = makeCiceApi(makeFixtureFetch(options));
  const root = createRoot(el);
  flushSync(() => root.render(React.createElement(CiceApp, { api, ...props })));
  return root;
}
`;

let lib;
let win;
let dir;
const errors = [];
const realError = console.error;

before(async () => {
  win = new Window({ url: 'http://localhost/portal/indago/surveys' });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'location', 'history', 'addEventListener', 'removeEventListener', 'scrollTo']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? win : typeof win[k] === 'function' ? win[k].bind(win) : win[k], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 240)); };
  dir = mkdtempSync(join(tmpdir(), 'cice-dom-'));
  const out = join(dir, 'bundle.mjs');
  await build({ stdin: { contents: ENTRY, resolveDir: here, loader: 'jsx' }, bundle: true, format: 'esm', platform: 'browser', outfile: out,
    jsx: 'automatic', loader: { '.jsx': 'jsx', '.css': 'empty' }, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"development"' } });
  lib = await import(pathToFileURL(out).href);
});

after(() => {
  console.error = realError;
  rmSync(dir, { recursive: true, force: true });
  win.happyDOM.close();
});

async function until(check, what) {
  for (let i = 0; i < 50; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(`Timed out waiting for ${what}`);
}

function start(path, options, props) {
  history.replaceState(null, '', path);
  const el = document.createElement('div');
  document.body.appendChild(el);
  const before = errors.length;
  const root = lib.mount(el, options, props);
  return { el, warnings: () => errors.slice(before), unmount: () => { root.unmount(); el.remove(); } };
}

const navLabels = el => [...el.querySelectorAll('.cice-sidebar__item')].map(a => a.firstChild.textContent);
const click = node => node.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
function setValue(node, value) {
  const proto = node.tagName === 'SELECT' ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, value);
  node.dispatchEvent(new win.Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}

test('a researcher sees the survey list grouped by client and service', async () => {
  const { el, warnings, unmount } = start('/portal/indago/surveys', { role: 'researcher' });
  await until(() => el.querySelector('.cice-wave'), 'the survey list');
  assert.deepEqual(navLabels(el), ['Surveys', 'Fieldwork', 'Exports']);
  assert.equal(el.querySelector('[aria-current=page]').firstChild.textContent, 'Surveys');
  assert.deepEqual([...el.querySelectorAll('.cice-group__client')].map(h => h.textContent), ['Harbour Bank (invented)', 'Meridian Insurance (invented)']);
  const waves = [...el.querySelectorAll('.cice-wave__link')].map(a => a.textContent);
  assert.deepEqual(waves.slice(0, 3), ['Branch experience, wave 3', 'Branch experience, wave 2', 'Mobile app onboarding']);
  assert.match(el.textContent, /214 of 600/);
  assert.ok(el.querySelector('a.cice-btn[href="/portal/indago/surveys/new"]'), 'Create a survey is offered');
  assert.equal(el.querySelector('.cice-preview-note'), null, 'the portal shows no preview note');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('search and status filters narrow the list', async () => {
  const { el, unmount } = start('/portal/indago/surveys', { role: 'researcher' });
  await until(() => el.querySelector('.cice-wave'), 'the survey list');
  setValue(el.querySelector('input[type=search]'), 'claims');
  await until(() => el.querySelectorAll('.cice-wave').length === 1, 'one result');
  assert.equal(el.querySelector('[role=status]').textContent, '1 survey');
  click([...el.querySelectorAll('button')].find(b => b.textContent === 'Clear'));
  await until(() => el.querySelectorAll('.cice-wave').length === 4, 'all four back');
  setValue(el.querySelectorAll('.cice-filters select')[1], 'draft');
  await until(() => el.querySelectorAll('.cice-wave').length === 1, 'one draft');
  setValue(el.querySelector('input[type=search]'), 'nothing like this');
  await until(() => /Nothing matches/.test(el.textContent), 'the empty message');
  unmount();
});

test('a supervisor reads the list but cannot create', async () => {
  const { el, unmount } = start('/portal/indago/surveys/new', { role: 'supervisor' });
  await until(() => el.querySelector('.cice-wave'), 'the survey list');
  assert.equal(el.querySelector('a.cice-btn[href$="/new"]'), null);
  assert.equal(el.querySelector('form'), null, 'the create form is not shown at /new');
  unmount();
});

test('an interviewer and a client viewer land on their own screens, never the survey list', async () => {
  for (const [role, label] of [['interviewer', 'Field tablet'], ['client_viewer', 'Dashboard']]) {
    const { el, warnings, unmount } = start('/portal/indago/surveys', { role });
    await until(() => el.querySelector('.cice-notice'), `${role} landing`);
    assert.deepEqual(navLabels(el), [label]);
    assert.equal(el.querySelector('.cice-notice h1').textContent, label);
    assert.equal(el.querySelector('.cice-wave'), null);
    assert.deepEqual(warnings(), []);
    unmount();
  }
});

test('an admin sees member and client links marked as coming next', async () => {
  const { el, unmount } = start('/portal/indago/surveys/members', { role: 'admin' });
  await until(() => el.querySelector('.cice-notice'), 'the members notice');
  assert.deepEqual(navLabels(el), ['Surveys', 'Fieldwork', 'Exports', 'Members', 'Clients']);
  assert.equal(el.querySelectorAll('.cice-soon').length, 4);
  assert.equal(el.querySelector('[aria-current=page]').firstChild.textContent, 'Members');
  click(el.querySelector('.cice-sidebar__item[href="/portal/indago/surveys"]'));
  await until(() => el.querySelector('.cice-wave'), 'the list after clicking Surveys');
  assert.equal(location.pathname, '/portal/indago/surveys');
  unmount();
});

test('creating a survey checks the fields, posts the draft and opens it', async () => {
  const calls = [];
  const { el, warnings, unmount } = start('/portal/indago/surveys/new', { role: 'researcher', calls });
  await until(() => el.querySelectorAll('form select option').length === 3, 'the client list');
  const form = el.querySelector('form');
  form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => el.querySelectorAll('.cice-problem').length === 3, 'three problems');
  await until(() => document.activeElement === form.querySelector('select'), 'focus on the first problem');
  assert.equal(calls.filter(c => c.method === 'POST').length, 0, 'nothing is posted while fields are missing');
  const [client, name, service, , target] = form.querySelectorAll('select, input');
  setValue(client, '0b6f2d1e-1c3a-4e1f-9a71-6d2a0c1e7a02');
  setValue(name, 'Motor claims pilot');
  setValue(service, 'Claims');
  setValue(target, '0');
  form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => el.querySelectorAll('.cice-problem').length === 1, 'the target problem');
  assert.match(el.querySelector('.cice-problem').textContent, /whole number above 0/);
  setValue(target, '250');
  form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => /Motor claims pilot/.test(el.querySelector('.cice-title')?.textContent || ''), 'the new survey page');
  const post = calls.find(c => c.method === 'POST');
  assert.deepEqual(post.body, { clientId: '0b6f2d1e-1c3a-4e1f-9a71-6d2a0c1e7a02', name: 'Motor claims pilot', service: 'Claims', wave: 'Wave 1', target: 250 });
  assert.match(location.pathname, /^\/portal\/indago\/surveys\/[0-9a-f-]{36}$/);
  assert.match(el.textContent, /Nothing launched yet/);
  assert.match(el.textContent, /0 of 250/);
  assert.deepEqual(warnings(), []);
  unmount();
});

test('a survey page lists its locked versions', async () => {
  const { el, unmount } = start('/portal/indago/surveys/5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001', { role: 'supervisor' });
  await until(() => el.querySelector('.cice-versions'), 'the versions');
  assert.deepEqual([...el.querySelectorAll('.cice-versions li')].map(li => li.querySelector('.cice-mono').textContent), ['v1', 'v2']);
  unmount();
  const missing = start('/portal/indago/surveys/00000000-0000-4000-8000-000000000000', { role: 'researcher' });
  await until(() => missing.el.querySelector('[role=alert]'), 'the not found message');
  assert.match(missing.el.textContent, /That survey was not found/);
  missing.unmount();
});

test('sign-in, open access and server errors show a plain message', async () => {
  for (const [fail, text] of [[401, /sign-in has ended/], [403, /closed while the portal is in open access/], [500, /went wrong on the server/]]) {
    const signOuts = [];
    const { el, unmount } = start('/portal/indago/surveys', { fail }, { onSignOut: () => signOuts.push(1) });
    await until(() => el.querySelector('[role=alert]'), `the ${fail} message`);
    assert.match(el.textContent, text);
    assert.equal(el.querySelector('.cice-sidebar'), null);
    const signOut = [...el.querySelectorAll('button')].find(b => b.textContent === 'Sign out');
    assert.equal(Boolean(signOut), fail === 401);
    unmount();
  }
});

test('the demo preview marks invented data and keeps its own base path', async () => {
  const { el, unmount } = start('/demo/surveys', { role: 'researcher' }, { base: '/demo/surveys', preview: true });
  await until(() => el.querySelector('.cice-wave'), 'the demo list');
  assert.match(el.querySelector('.cice-preview-note').textContent, /invented data/);
  assert.ok(el.querySelector('a.cice-btn[href="/demo/surveys/new"]'));
  unmount();
});
