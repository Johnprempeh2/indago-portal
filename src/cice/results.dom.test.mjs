// The Results screen (live dashboard) in a DOM (happy-dom) on the invented fixtures, scored by the server's own
// dashboard code: whole-survey scores, the cut by branch with a held group, switching survey and cut, and roles.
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
import Results from '${join(here, 'screens/Results.jsx')}';
import { makeCiceApi } from '${join(here, 'api.mjs')}';
import { makeFixtureFetch } from '${join(here, 'fixtures.mjs')}';
export function mountResults(el, options) {
  const root = createRoot(el);
  flushSync(() => root.render(React.createElement(Results, { api: makeCiceApi(makeFixtureFetch(options)) })));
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
  win = new Window({ url: 'http://localhost/portal/indago/surveys/results' });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'location', 'history', 'addEventListener', 'removeEventListener', 'scrollTo']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? win : typeof win[k] === 'function' ? win[k].bind(win) : win[k], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 240)); };
  dir = mkdtempSync(join(tmpdir(), 'cice-results-'));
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
const scores = el => [...el.querySelectorAll('.cice-score')].map(s => [s.querySelector('h3').textContent, s.querySelector('.cice-score__value').textContent]);

test('staff get Results in the menu, ready to use', async () => {
  history.replaceState(null, '', '/portal/indago/surveys/results');
  const { el, warnings, unmount } = mount(lib.mountApp, { role: 'supervisor' });
  await until(() => el.querySelector('.cice-score'), 'the scores');
  assert.equal(el.querySelector('.cice-sidebar__item[aria-current=page]').textContent, 'Results');
  assert.equal(el.querySelector('.cice-title').textContent, 'Live dashboard');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('a researcher sees whole-survey scores and the cut by branch, with a small branch held', async () => {
  history.replaceState(null, '', '/portal/indago/surveys/results');
  const calls = [];
  const { el, warnings, unmount } = mount(lib.mountResults, { role: 'researcher', calls });
  await until(() => el.querySelector('.cice-cut'), 'the cut table');
  const [survey, cut] = el.querySelectorAll('.cice-filters select');
  assert.deepEqual([...survey.querySelectorAll('option')].map(o => o.textContent), ['Branch experience, wave 3', 'Branch experience, wave 2', 'Claims journey'], 'drafts have no dashboard');
  assert.equal(cut.value, 'q1', 'the first cut opens by itself');
  assert.deepEqual(calls.filter(c => c.path.includes('dashboard')).map(c => c.path), [
    'surveys/5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001/dashboard', 'surveys/5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001/dashboard']);
  assert.match(el.textContent, /Whole survey · 214 interviews/);
  assert.deepEqual(scores(el), [['Satisfaction', '57%'], ['Net Promoter Score', '-17']]);
  assert.equal(el.querySelector('#cut-title').textContent, 'Which branch did you visit today?');
  const table = rows(el);
  assert.deepEqual(table.map(r => r[0]), ['Harbour Road', 'Market Square', 'Airport City']);
  assert.deepEqual(table[0].slice(1), ['118', '64%', '0']);
  assert.deepEqual(table[2].slice(1), ['25', 'Held 25 ratings', 'Held 25 ratings'], 'under 30: count only');
  assert.equal(el.querySelectorAll('.cice-cut tbody tr')[2].querySelectorAll('.cice-bar__fill').length, 0, 'no bar for a held group');
  assert.match(el.querySelector('.cice-cut .cice-caption').textContent, /1 group is held: fewer than 30 ratings/);
  assert.match(location.search, /survey=5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001&cut=q1/, 'the view is in the address');

  choose(cut, '');
  await until(() => !el.querySelector('.cice-cut'), 'the whole survey only');
  choose(survey, '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0004');
  await until(() => el.querySelector('.cice-cut') && /Claims|claim/.test(el.querySelector('#cut-title').textContent), 'the claims survey');
  assert.deepEqual(scores(el).map(s => s[0]), ['Loyalty']);
  assert.match(el.textContent, /37 interviews/);
  assert.ok(rows(el).every(r => r[2].startsWith('Held')), 'every claim type is under 30');
  const asked = () => calls.filter(c => c.path === 'surveys/5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0004/dashboard').length;
  const before = asked();
  click(button(el, 'Refresh'));
  await until(() => asked() === before + 1, 'one refresh call, on the cut shown');
  await until(() => /Updated/.test(el.textContent), 'the updated time');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('the address opens one survey and cut, and errors show plainly', async () => {
  history.replaceState(null, '', '/portal/indago/surveys/results?survey=5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0002&cut=');
  const calls = [];
  const first = mount(lib.mountResults, { role: 'admin', calls });
  await until(() => first.el.querySelector('.cice-score'), 'wave 2');
  assert.equal(first.el.querySelector('.cice-filters select').value, '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0002');
  assert.equal(first.el.querySelector('.cice-cut'), null, 'whole survey only, as the address asked');
  assert.match(first.el.textContent, /612 interviews/);
  first.unmount();

  const none = mount((node, options) => {
    const root = lib.mountResults(node, options);
    return root;
  }, { role: 'researcher', fail: 403 });
  await until(() => none.el.querySelector('[role=alert]'), 'the error');
  assert.match(none.el.textContent, /invited sign-in/);
  none.unmount();
});
