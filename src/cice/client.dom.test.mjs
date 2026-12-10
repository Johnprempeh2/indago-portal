// The client dashboard in a DOM (happy-dom) on the invented fixtures: a client viewer sees only their own client's
// launched surveys in their brand, the dashboard with complementary holds, the signed report only, and no export.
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
import ClientDashboard from '${join(here, 'screens/ClientDashboard.jsx')}';
import { makeCiceApi } from '${join(here, 'api.mjs')}';
import { makeFixtureFetch } from '${join(here, 'fixtures.mjs')}';
export function mountClient(el, options, saveFile) {
  const root = createRoot(el);
  flushSync(() => root.render(React.createElement(ClientDashboard, { api: makeCiceApi(makeFixtureFetch(options)), saveFile })));
  return root;
}
export function mountApp(el, options) {
  const root = createRoot(el);
  flushSync(() => root.render(React.createElement(CiceApp, { api: makeCiceApi(makeFixtureFetch(options)) })));
  return root;
}
`;

let lib;
let win;
let dir;
const errors = [];
const realError = console.error;

before(async () => {
  win = new Window({ url: 'http://localhost/portal/indago/surveys/dashboard' });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'location', 'history', 'addEventListener', 'removeEventListener', 'scrollTo']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? win : typeof win[k] === 'function' ? win[k].bind(win) : win[k], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 240)); };
  dir = mkdtempSync(join(tmpdir(), 'cice-client-'));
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
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(`Timed out waiting for ${what}`);
}

function mount(fn, ...args) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const before = errors.length;
  const root = fn(el, ...args);
  return { el, warnings: () => errors.slice(before), unmount: () => { root.unmount(); el.remove(); } };
}

const click = node => node.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
const button = (el, text) => [...el.querySelectorAll('button')].find(b => b.textContent.trim() === text);
function choose(select, value) {
  Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value').set.call(select, value);
  select.dispatchEvent(new win.Event('change', { bubbles: true }));
}
const rows = el => [...el.querySelectorAll('.cice-cut tbody tr')].map(tr => [...tr.children].map(c => c.textContent));

test('a client viewer gets only the Dashboard, ready, with no export anywhere', async () => {
  history.replaceState(null, '', '/portal/indago/surveys/dashboard');
  const { el, warnings, unmount } = mount(lib.mountApp, { role: 'client_viewer' });
  await until(() => el.querySelector('.cice-score'), 'the scores');
  assert.deepEqual([...el.querySelectorAll('.cice-sidebar__item')].map(a => a.textContent), ['Dashboard']);
  assert.equal(el.querySelector('.cice-soon'), null, 'not "Coming next" any more');
  assert.ok(![...el.querySelectorAll('button, a')].some(node => /export|csv|spss/i.test(node.textContent)), 'no bulk export');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('own client only, in its brand, with complementary holds and the signed report', async () => {
  history.replaceState(null, '', '/portal/indago/surveys/dashboard');
  const calls = [];
  const saved = [];
  const { el, warnings, unmount } = mount(lib.mountClient, { role: 'client_viewer', calls }, (name, blob) => saved.push({ name, blob }));
  await until(() => el.querySelector('.cice-cut'), 'the cut table');
  assert.equal(el.querySelector('.cice-client__brand').textContent, 'Harbour Bank (invented)Customer experience dashboard');
  assert.equal(el.querySelector('.cice-client').style.getPropertyValue('--brand'), '#0F5C8C', 'the client accent');
  const [survey, cut] = el.querySelectorAll('.cice-filters select');
  assert.deepEqual([...survey.querySelectorAll('option')].map(o => o.textContent), ['Branch experience, wave 3', 'Branch experience, wave 2'],
    'launched surveys of this client only');
  assert.equal(cut.value, 'q1');
  assert.ok(calls.every(c => c.path === 'me' || c.path === 'clients' || c.path.startsWith('client/')), 'never a staff route');
  const table = rows(el);
  assert.deepEqual(table.map(r => r[0]), ['Harbour Road', 'Market Square', 'Airport City']);
  assert.match(table[0][2], /%$/, 'a big branch shows its score');
  assert.match(table[1][2], /^Held/, 'Market Square is held too, so Airport City cannot be worked out from the total');
  assert.match(table[2][2], /^Held/);
  assert.match(el.querySelector('.cice-cut .cice-caption').textContent, /^1 group is held: fewer than 30 ratings.*A larger group is held too/);
  assert.match(location.search, /survey=5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001&cut=q1/);
  assert.match(el.querySelector('.cice-client__report').textContent, /once it is signed off/, 'wave 3 has no signed report');
  assert.equal(el.querySelector('.cice-client__report button'), null);

  choose(survey, '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0002');
  await until(() => el.querySelector('.cice-client__report button'), 'the signed wave 2 report');
  assert.match(el.querySelector('.cice-client__report').textContent, /Signed off by Indago on 14 Oct 2026 \(version 1\)/);
  click(button(el, 'Download PDF'));
  await until(() => saved.length === 1, 'the saved file');
  assert.equal(saved[0].name, 'branch-experience-wave-2-report-v1-preview-note.txt');
  assert.ok(calls.some(c => c.path === 'client/surveys/5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0002/report'), 'the client report route');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('errors show plainly', async () => {
  history.replaceState(null, '', '/portal/indago/surveys/dashboard');
  const { el, unmount } = mount(lib.mountClient, { role: 'client_viewer', fail: 500 });
  await until(() => el.querySelector('[role=alert]'), 'the error');
  assert.match(el.querySelector('[role=alert]').textContent, /went wrong/);
  unmount();
});
