// The Exports screen in a DOM (happy-dom) on the invented fixtures: start a CSV, wait while the server builds it,
// download it, keep it across a reload of the tab, and show a failed build with "Start again".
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
import Exports from '${join(here, 'screens/Exports.jsx')}';
import { makeCiceApi } from '${join(here, 'api.mjs')}';
import { makeFixtureFetch } from '${join(here, 'fixtures.mjs')}';
export function mountExports(el, options, props) {
  const root = createRoot(el);
  flushSync(() => root.render(React.createElement(Exports, { api: makeCiceApi(makeFixtureFetch(options)), delayFor: () => 5, ...props })));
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
  win = new Window({ url: 'http://localhost/portal/indago/surveys/exports' });
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'location', 'history', 'addEventListener', 'removeEventListener', 'scrollTo']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? win : typeof win[k] === 'function' ? win[k].bind(win) : win[k], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 240)); };
  dir = mkdtempSync(join(tmpdir(), 'cice-exports-'));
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

function memory() {
  const map = new Map();
  return { map, getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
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
const radio = (el, text) => [...el.querySelectorAll('.cice-option')].find(l => l.textContent.startsWith(text)).querySelector('input');
function choose(select, value) {
  Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value').set.call(select, value);
  select.dispatchEvent(new win.Event('change', { bubbles: true }));
}

test('exports appear in the menu for staff, ready to use', async () => {
  history.replaceState(null, '', '/portal/indago/surveys/exports');
  const { el, warnings, unmount } = mount(lib.mountApp, { role: 'supervisor' });
  await until(() => el.querySelector('#new-export'), 'the export form');
  const item = el.querySelector('.cice-sidebar__item[aria-current=page]');
  assert.equal(item.textContent, 'Exports', 'no "Coming next" on Exports');
  assert.equal(el.querySelector('.cice-title').textContent, 'Export answers');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('a researcher starts a labelled CSV of one version, waits, and downloads it', async () => {
  const calls = [];
  const saved = [];
  const storage = memory();
  const { el, warnings, unmount } = mount(lib.mountExports, { role: 'researcher', calls }, { storage, saveFile: (name, blob) => saved.push({ name, blob }) });
  await until(() => el.querySelector('#new-export'), 'the export form');
  const [survey, versions] = el.querySelectorAll('#new-export ~ form select, form select');
  assert.deepEqual([...survey.querySelectorAll('option')].map(o => o.textContent), ['Branch experience, wave 3', 'Branch experience, wave 2', 'Claims journey'], 'drafts cannot be exported');
  assert.deepEqual([...survey.querySelectorAll('optgroup')].map(g => g.label), ['Harbour Bank (invented)', 'Meridian Insurance (invented)']);
  assert.deepEqual([...versions.querySelectorAll('option')].map(o => o.textContent), ['Every version (1 to 2)', 'Version 2 only', 'Version 1 only']);
  assert.match(el.textContent, /the columns follow the newest version's questions/);
  choose(versions, '1');
  click(radio(el, 'Labels'));
  click(button(el, 'Start the export'));
  await until(() => el.querySelector('.cice-export[data-status=ready]'), 'the export to be ready');
  assert.deepEqual(calls.find(c => c.method === 'POST').body, { format: 'csv', labels: 'labels', version: 1 });
  assert.ok(calls.filter(c => c.method === 'GET' && /^exports\/[^/]+$/.test(c.path)).length >= 2, 'it polled until ready');
  const row = el.querySelector('.cice-export');
  assert.match(row.textContent, /Branch experience, wave 3CSVLabelsVersion 1/);
  assert.match(row.textContent, /Ready 107 responses/);
  assert.match(row.textContent, /Kept until \d{1,2} [A-Z][a-z]{2} \d{4}/, 'the screen shows when the file is deleted');
  click(button(row, 'Download CSV'));
  await until(() => saved.length === 1, 'the download');
  assert.equal(saved[0].name, 'branch-experience-wave-3-wave-3-v1.csv');
  assert.match(await saved[0].blob.text(), /^response_id,channel,status,version,q1,q2,q3/);
  await until(() => /Downloaded/.test(row.textContent), 'the downloaded note');
  assert.equal(JSON.parse(storage.map.get('cice-exports')).length, 1, 'the tab keeps the export id');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('an SPSS export sends codes, and a reload of the tab finds kept exports again', async () => {
  const storage = memory();
  const first = mount(lib.mountExports, { role: 'admin' }, { storage, saveFile: () => {} });
  await until(() => first.el.querySelector('#new-export'), 'the export form');
  click(radio(first.el, 'SPSS'));
  await until(() => !/Answers as/.test(first.el.textContent), 'the codes or labels choice to go');
  click(button(first.el, 'Start the export'));
  await until(() => first.el.querySelector('.cice-export[data-status=ready]'), 'the SPSS export');
  assert.match(first.el.querySelector('.cice-export').textContent, /SPSS \(\.sav\)Every version/);
  first.unmount();

  const calls = [];
  const again = mount(lib.mountExports, { role: 'admin', calls }, { storage, saveFile: () => {} });
  await until(() => again.el.querySelector('.cice-export'), 'the kept export');
  // A new fixture server does not know the old id, so the kept export reads as gone, with a plain message.
  await until(() => again.el.querySelector('.cice-export[data-status=failed]'), 'the gone export');
  assert.match(again.el.textContent, /no longer available/);
  assert.ok(calls.some(c => c.method === 'GET' && c.path.startsWith('exports/')), 'it asked the server about the kept export');
  assert.deepEqual(again.warnings(), []);
  again.unmount();
});

test('a failed build shows the server reason and can start again', async () => {
  const calls = [];
  const { el, warnings, unmount } = mount(lib.mountExports, { role: 'researcher', calls, exportProblem: 'Too many responses' }, { storage: memory(), saveFile: () => {} });
  await until(() => el.querySelector('#new-export'), 'the export form');
  click(button(el, 'Start the export'));
  await until(() => el.querySelector('.cice-export[data-status=failed]'), 'the failed export');
  assert.match(el.querySelector('.cice-export [role=alert]').textContent, /Too many responses/);
  click(button(el, 'Start again'));
  await until(() => calls.filter(c => c.method === 'POST').length === 2, 'a second request');
  await until(() => el.querySelectorAll('.cice-export').length === 2, 'both exports listed');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('a file past 30 days shows as expired and can be run again', async () => {
  const calls = [];
  const saved = [];
  const { el, warnings, unmount } = mount(lib.mountExports, { role: 'researcher', calls, exportsExpire: true }, { storage: memory(), saveFile: (name, blob) => saved.push(name) });
  await until(() => el.querySelector('#new-export'), 'the export form');
  click(button(el, 'Start the export'));
  await until(() => el.querySelector('.cice-export[data-status=ready]'), 'the export to be ready');
  click(button(el, 'Download CSV'));
  await until(() => el.querySelector('.cice-export[data-status=expired]'), 'the expired export');
  const row = el.querySelector('.cice-export');
  assert.match(row.textContent, /Expired This export file was deleted after 30 days\. Run the export again\./);
  assert.doesNotMatch(row.textContent, /Kept until/);
  assert.equal(button(row, 'Download CSV'), undefined);
  assert.deepEqual(saved, []);
  click(button(row, 'Run again'));
  await until(() => calls.filter(c => c.method === 'POST').length === 2, 'a new export');
  await until(() => el.querySelectorAll('.cice-export').length === 2, 'both exports listed');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('with nothing launched the screen says so', async () => {
  const fetcher = lib.mountExports;
  const { el, unmount } = mount((node, options) => fetcher(node, options, { storage: memory(), api: {
    surveys: async () => [{ id: 'x', name: 'Draft only', status: 'draft', currentVersion: null, clientId: 'c' }],
    clients: async () => [], exportStatus: async () => ({}),
  } }), { role: 'researcher' });
  await until(() => /Nothing to export yet/.test(el.textContent), 'the empty state');
  assert.equal(el.querySelector('#new-export'), null);
  unmount();
});
