// The wave report panel on Results in a DOM (happy-dom) on the invented fixtures (GRE-8103 shapes): review downloads,
// sign-off with a confirm step, the client link, signing again, a stale version, withdrawing, and a supervisor's view.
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
import Results from '${join(here, 'screens/Results.jsx')}';
import { makeCiceApi } from '${join(here, 'api.mjs')}';
import { fixtureMe, makeFixtureFetch } from '${join(here, 'fixtures.mjs')}';
export function mountResults(el, options, saved, wrap = fetcher => fetcher) {
  const root = createRoot(el);
  const api = makeCiceApi(wrap(makeFixtureFetch(options)));
  flushSync(() => root.render(React.createElement(Results, { api, me: fixtureMe(options.role), saveFile: (name, blob) => saved.push(name) })));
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
  dir = mkdtempSync(join(tmpdir(), 'cice-report-'));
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

const panel = el => el.querySelector('.cice-report');
const WAVE3 = '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001';
const WAVE2 = '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0002';

test('a researcher reviews, signs off and gets the client link', async () => {
  history.replaceState(null, '', `/portal/indago/surveys/results?survey=${WAVE3}`);
  const calls = [];
  const saved = [];
  const { el, warnings, unmount } = mount(lib.mountResults, { role: 'researcher', calls }, saved);
  await until(() => panel(el)?.querySelector('.cice-chip'), 'the report status');
  assert.equal(panel(el).querySelector('.cice-chip').textContent, 'Not signed off');
  assert.match(panel(el).textContent, /The client sees no report until it is signed off/);
  assert.match(panel(el).textContent, /link to send opens here once the report is signed off/);
  assert.equal(panel(el).querySelector('code'), null, 'no client link before sign-off');

  click(button(panel(el), 'Download PDF'));
  await until(() => saved.length === 1, 'the review download');
  assert.equal(saved[0], 'branch-experience-wave-3-report-v2-preview-note.txt');
  assert.ok(calls.some(c => c.path === `surveys/${WAVE3}/report` && c.method === 'GET'), 'the staff report route, live numbers');

  click(button(panel(el), 'Sign off version 2'));
  await until(() => panel(el).querySelector('[role=alertdialog]'), 'the confirm step');
  assert.equal(calls.filter(c => c.path.endsWith('report/sign-off')).length, 0, 'nothing is signed before the confirm');
  click(button(panel(el), 'Sign off'));
  await until(() => panel(el).querySelector('.cice-chip').textContent === 'Signed off', 'signed off');
  assert.deepEqual(calls.find(c => c.method === 'POST' && c.path === `surveys/${WAVE3}/report/sign-off`).body, { version: 2 });
  assert.match(panel(el).textContent, /Version 2 signed off by Demo Person on .*, on 214 responses/);
  assert.equal(panel(el).querySelector('code').textContent, `http://localhost/portal/indago/surveys/dashboard?survey=${WAVE3}`);
  assert.ok(button(panel(el), 'Sign off again'), 'signing again replaces');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('a stale version reloads the status, and withdrawing takes the report away', async () => {
  history.replaceState(null, '', `/portal/indago/surveys/results?survey=${WAVE2}`);
  const calls = [];
  // Someone launches version 2 of wave 2 while this page is open: the server answers 409 stale and the newer status.
  let launched = false;
  const wrap = fetcher => async (url, init = {}) => {
    if (launched && url.endsWith(`surveys/${WAVE2}/report/status`)) {
      return { ok: true, status: 200, json: async () => ({ signedOff: { version: 1, by: 'Ama Researcher', at: '2026-10-14T10:30:00Z', base: 612 }, latestVersion: 2 }) };
    }
    if (launched && url.endsWith('report/sign-off') && init.method === 'POST') {
      calls.push({ method: 'POST', path: 'stale' });
      return { ok: false, status: 409, json: async () => ({ error: 'Version 2 is the newest.', code: 'stale', latestVersion: 2 }) };
    }
    return fetcher(url, init);
  };
  const { el, warnings, unmount } = mount(lib.mountResults, { role: 'admin', calls }, [], wrap);
  await until(() => panel(el)?.querySelector('.cice-chip'), 'the report status');
  assert.equal(panel(el).querySelector('.cice-chip').textContent, 'Signed off');
  assert.match(panel(el).textContent, /Version 1 signed off by Ama Researcher on 14 Oct 2026/);

  launched = true;
  click(button(panel(el), 'Sign off again'));
  await until(() => button(panel(el), 'Sign off'), 'the confirm step');
  click(button(panel(el), 'Sign off'));
  await until(() => panel(el).querySelector('[role=alert]'), 'the stale message');
  assert.match(panel(el).querySelector('[role=alert]').textContent, /Version 2 is now the newest. Review its report/);
  assert.equal(panel(el).querySelector('.cice-chip').textContent, 'Older version signed');
  assert.match(panel(el).textContent, /The client keeps the version 1 report until you sign off version 2/);

  launched = false;
  click(button(panel(el), 'Withdraw sign-off'));
  await until(() => button(panel(el), 'Withdraw'), 'the confirm step');
  click(button(panel(el), 'Withdraw'));
  await until(() => panel(el).querySelector('.cice-chip').textContent === 'Not signed off', 'withdrawn');
  assert.ok(calls.some(c => c.method === 'DELETE' && c.path === `surveys/${WAVE2}/report/sign-off`));
  assert.equal(panel(el).querySelector('code'), null, 'no client link once withdrawn');
  assert.deepEqual(warnings(), []);
  unmount();
});

test('a supervisor sees the status and can review, but cannot sign', async () => {
  history.replaceState(null, '', `/portal/indago/surveys/results?survey=${WAVE2}`);
  const { el, warnings, unmount } = mount(lib.mountResults, { role: 'supervisor' }, []);
  await until(() => panel(el)?.querySelector('.cice-chip'), 'the report status');
  assert.match(panel(el).textContent, /Version 1 signed off on 14 Oct 2026/, 'the signer is not sent to supervisors');
  assert.ok(button(panel(el), 'Download PowerPoint'));
  assert.equal([...panel(el).querySelectorAll('button')].some(b => /Sign off|Withdraw/.test(b.textContent)), false);
  assert.match(panel(el).textContent, /Admins and researchers sign off reports/);
  assert.deepEqual(warnings(), []);
  unmount();
});
