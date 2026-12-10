// The respondent's web link page and the survey page's links panel, in a DOM (happy-dom) on the invented
// fixtures. The fixture server finishes a response with the same engine check as Mason's public routes.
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
import WebSurvey from '${join(here, 'screens/WebSurvey.jsx')}';
import { makeCiceApi, makePublicSurveyApi } from '${join(here, 'api.mjs')}';
import { makeFixtureFetch, FIXTURE_TOKENS } from '${join(here, 'fixtures.mjs')}';
export { FIXTURE_TOKENS, makeFixtureFetch };
export function mountSurvey(el, fetcher, props) {
  const root = createRoot(el);
  flushSync(() => root.render(React.createElement(WebSurvey, { api: makePublicSurveyApi(fetcher), ...props })));
  return root;
}
export function mountApp(el, options) {
  const root = createRoot(el);
  flushSync(() => root.render(React.createElement(CiceApp, { api: makeCiceApi(makeFixtureFetch(options)) })));
  return root;
}
`;

const LIVE = '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0001';
const CLOSED = '5c1e8a40-7d2b-4b8e-8f10-2a9c6e1d0002';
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
  dir = mkdtempSync(join(tmpdir(), 'cice-web-'));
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
  for (let i = 0; i < 80; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(`Timed out waiting for ${what}`);
}

function memory() {
  const map = new Map();
  return { map, getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
}

function mounted(mount) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const before = errors.length;
  const root = mount(el);
  return { el, warnings: () => errors.slice(before), unmount: () => { root.unmount(); el.remove(); } };
}

const respondent = (fetcher, props) => mounted(el => lib.mountSurvey(el, fetcher, props));
const click = node => node.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
const tick = node => node.click();
const button = (el, text) => [...el.querySelectorAll('button')].find(b => (typeof text === 'string' ? b.textContent === text : text.test(b.textContent)));
const question = el => el.querySelector('.cice-respondent__question')?.textContent;
const pick = (el, text) => tick([...el.querySelectorAll('.cice-option, .cice-point')].find(o => o.textContent === text).querySelector('input'));
function setValue(node, value) {
  const proto = { SELECT: win.HTMLSelectElement, TEXTAREA: win.HTMLTextAreaElement }[node.tagName]?.prototype || win.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, value);
  node.dispatchEvent(new win.Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}
async function next(el, from) {
  click(button(el, 'Next'));
  await until(() => question(el) !== from, `past "${from}"`);
}

test('a respondent agrees, answers on the shared engine, and the server accepts the finished response', async () => {
  const calls = [];
  const storage = memory();
  const token = lib.FIXTURE_TOKENS.poster;
  const { el, warnings, unmount } = respondent(lib.makeFixtureFetch({ calls }), { token, storage });
  await until(() => button(el, 'I agree: start the survey'), 'the consent screen');
  assert.equal(el.querySelector('.cice-web__client').textContent, 'Harbour Bank (invented)');
  assert.equal(el.querySelector('.cice-web').style.getPropertyValue('--brand'), '#0F5C8C', "the client's readable accent");
  assert.match(el.querySelector('.cice-respondent__consent').textContent, /your visit to the branch today/);
  assert.equal(el.querySelector('.cice-chip'), null, 'no preview chip on the portal');
  assert.ok(!calls.some(c => c.path.endsWith('/start')), 'nothing is recorded before consent');

  click(button(el, 'I agree: start the survey'));
  await until(() => question(el) === 'Which branch did you visit today?', 'q1');
  assert.deepEqual(calls.find(c => c.path === `public/${token}/start`).body, { consent: true });
  click(button(el, 'Next'));
  await until(() => el.querySelector('.cice-respondent__issue'), 'the required message');
  pick(el, 'Market Square');
  await next(el, 'Which branch did you visit today?');
  await until(() => calls.some(c => c.path.endsWith('/save') && !c.body.done), 'a partial save');
  const partial = calls.find(c => c.path.endsWith('/save') && !c.body.done).body;
  assert.deepEqual(partial.answers, { q1: 2 });
  assert.equal(partial.done, false);

  pick(el, 'Cash or deposit'); pick(el, 'Loan enquiry');
  await next(el, 'What did you come in for?');
  assert.deepEqual([...el.querySelectorAll('.cice-option')].map(o => o.textContent), ['Cash or deposit', 'Loan enquiry'], 'q7 carries forward q2');
  pick(el, 'Loan enquiry');
  await next(el, 'Which of these were you able to finish today?');
  pick(el, '5');
  await next(el, 'How satisfied are you with your visit today?');
  for (const row of el.querySelectorAll('.cice-grid-answer__row')) tick(row.querySelectorAll('input')[3]);
  await next(el, 'How would you rate the branch on each of these?');
  pick(el, '9');
  click(button(el, 'Next'));
  await until(() => el.querySelector('.cice-web__end'), 'the end');
  assert.equal(question(el), 'Thank you. Your answers have been sent.');
  const done = calls.find(c => c.body?.done === true).body;
  assert.deepEqual(done.answers, { q1: 2, q2: [1, 3], q7: [3], q3: 5, q4: { wait: 4, staff: 4, clean: 4 }, q5: 9 });
  assert.deepEqual(JSON.parse(storage.map.get(`cice-weblink:${token}`)), { responseId: done.responseId, finished: 'complete' });
  assert.deepEqual(warnings(), []);
  unmount();

  // Opening the link again on this device thanks them without asking the server.
  const before = calls.length;
  const again = respondent(lib.makeFixtureFetch({ calls }), { token, storage });
  await until(() => again.el.querySelector('.cice-web__end'), 'the thank-you page');
  assert.equal(calls.length, before);
  again.unmount();
});

test('a full quota ends the survey with thanks, and does not name the quota', async () => {
  const { el, unmount } = respondent(lib.makeFixtureFetch(), { token: lib.FIXTURE_TOKENS.poster, storage: memory() });
  await until(() => button(el, 'I agree: start the survey'), 'the consent screen');
  click(button(el, 'I agree: start the survey'));
  await until(() => question(el) === 'Which branch did you visit today?', 'q1');
  pick(el, 'Harbour Road');
  click(button(el, 'Next'));
  await until(() => el.querySelector('.cice-web__end'), 'the end');
  assert.match(question(el), /already have enough answers from people like you/);
  assert.doesNotMatch(el.textContent, /quota|Harbour Road/i);
  unmount();
});

test('a respondent who closes the page carries on from where they stopped', async () => {
  const storage = memory();
  const fetcher = lib.makeFixtureFetch();
  const token = lib.FIXTURE_TOKENS.claims;
  const first = respondent(fetcher, { token, storage });
  await until(() => button(first.el, 'I agree: start the survey'), 'the consent screen');
  click(button(first.el, 'I agree: start the survey'));
  await until(() => question(first.el) === 'What kind of claim did you make?', 'q1');
  setValue(first.el.querySelector('select.cice-respondent__input'), '1');
  await next(first.el, 'What kind of claim did you make?');
  first.unmount();

  const calls = [];
  const second = respondent((url, init) => { calls.push(url); return fetcher(url, init); }, { token, storage });
  await until(() => question(second.el) === 'How easy was it to make your claim?', 'q2, with no consent screen again');
  assert.match(second.el.querySelector('.cice-respondent__meta').textContent, /Question 2/);
  click(button(second.el, 'Back'));
  await until(() => second.el.querySelector('select.cice-respondent__input')?.value === '1', 'q1 with its answer');
  assert.deepEqual(calls, [`/api/cice/public/${token}`]);
  second.unmount();
});

test('a used single-use link, a switched-off link and a refused finish each say so plainly', async () => {
  const used = respondent(lib.makeFixtureFetch(), { token: lib.FIXTURE_TOKENS.single[0], storage: memory() });
  await until(() => button(used.el, 'I agree: start the survey'), 'the consent screen');
  click(button(used.el, 'I agree: start the survey'));
  await until(() => used.el.querySelector('[role=alert]'), 'the refusal');
  assert.equal(question(used.el), 'You have already answered');
  used.unmount();

  const off = respondent(lib.makeFixtureFetch(), { token: lib.FIXTURE_TOKENS.web, storage: memory() });
  await until(() => off.el.querySelector('[role=alert]'), 'the refusal');
  assert.equal(question(off.el), 'This link is not available');
  off.unmount();

  const down = respondent(lib.makeFixtureFetch({ offline: true }), { token: lib.FIXTURE_TOKENS.poster, storage: memory() });
  await until(() => button(down.el, 'Try again'), 'the offline message');
  assert.match(down.el.textContent, /could not be reached/);
  down.unmount();

  // The server refuses the finish: the answers stay on the device with a way to send them again.
  let refuse = true;
  const base = lib.makeFixtureFetch();
  const fetcher = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : {};
    if (refuse && body.done) return { ok: false, status: 422, json: async () => ({ error: 'Some answers need another look before you finish.', code: 'invalid_answers', problems: [{ message: 'q2: Pick a value from the scale.' }] }) };
    return base(url, init);
  };
  const storage = memory();
  const { el, warnings, unmount } = respondent(fetcher, { token: lib.FIXTURE_TOKENS.claims, storage });
  await until(() => button(el, 'I agree: start the survey'), 'the consent screen');
  click(button(el, 'I agree: start the survey'));
  await until(() => el.querySelector('select.cice-respondent__input'), 'q1');
  setValue(el.querySelector('select.cice-respondent__input'), '2');
  await next(el, 'What kind of claim did you make?');
  pick(el, '5');
  await next(el, 'How easy was it to make your claim?');
  pick(el, '4');
  click(button(el, 'Next'));
  await until(() => button(el, 'Send my answers'), 'the send screen');
  await until(() => el.querySelector('.cice-problem-list'), 'the problems');
  assert.match(el.textContent, /Some answers need another look/);
  refuse = false;
  click(button(el, 'Send my answers'));
  await until(() => el.querySelector('.cice-web__end') && /Thank you/.test(question(el)), 'the thank-you');
  assert.deepEqual(warnings(), []);
  unmount();
});

const linksPanel = el => el.querySelector('[aria-labelledby=survey-links]');

test('a researcher sees, makes and switches off links; the QR code is drawn on the page', async () => {
  history.replaceState(null, '', `/portal/indago/surveys/${LIVE}`);
  const calls = [];
  const { el, warnings, unmount } = mounted(e => lib.mountApp(e, { role: 'researcher', calls }));
  await until(() => linksPanel(el)?.querySelector('.cice-link'), 'the links');
  const rows = () => [...linksPanel(el).querySelectorAll('.cice-link')];
  assert.equal(rows().length, 3, 'two open links and one batch');
  assert.match(rows()[0].textContent, /Market Square lobby poster QR codeOpen link/);
  assert.match(rows()[0].textContent, /https:\/\/example\.test\/s\/demoQrPosterMarketSquare00000001/);
  assert.match(rows()[0].textContent, /41 answers received/);
  assert.ok(rows()[0].querySelector('svg.cice-qr__code path').getAttribute('d').startsWith('M4 4h1v1h-1z'), 'a QR code link shows its code');
  assert.equal(rows()[1].querySelector('svg'), null, 'a web link hides its QR code until asked');
  assert.match(rows()[1].textContent, /Switched off/);
  assert.match(rows()[2].textContent, /Email list, November.*3 links, 1 answered/);

  click(button(rows()[1], 'Switch on'));
  await until(() => !/Switched off/.test(rows()[1].textContent), 'the link back on');
  assert.deepEqual(calls.at(-1).body, { active: true });

  click(button(linksPanel(el), 'Make a link'));
  await until(() => el.querySelector('.cice-links__new'), 'the form');
  click(button(el, 'Make the link'));
  await until(() => el.querySelector('#links-label-problem'), 'the label problem');
  setValue(el.querySelector('.cice-links__new input'), 'Survey cards, Airport City');
  tick([...el.querySelectorAll('.cice-links__new .cice-option')][1].querySelector('input'));
  await until(() => el.querySelector('.cice-links__new input[inputmode=numeric]'), 'the count field');
  setValue(el.querySelector('.cice-links__new input[inputmode=numeric]'), '2');
  click(button(el, 'Make the links'));
  await until(() => rows().length === 4, 'the new batch');
  assert.deepEqual(calls.find(c => c.method === 'POST').body, { kind: 'single_use', channel: 'qr', label: 'Survey cards, Airport City', count: 2 });
  assert.match(rows()[3].textContent, /Survey cards, Airport City.*2 links, 0 answered/);
  assert.deepEqual(warnings(), []);
  unmount();
});

test('supervisors see no links; a closed survey lists its links but makes no more', async () => {
  history.replaceState(null, '', `/portal/indago/surveys/${LIVE}`);
  const supervisor = mounted(e => lib.mountApp(e, { role: 'supervisor' }));
  await until(() => supervisor.el.querySelector('#survey-versions'), 'the survey page');
  assert.equal(linksPanel(supervisor.el), null);
  supervisor.unmount();

  history.replaceState(null, '', `/portal/indago/surveys/${CLOSED}`);
  const closed = mounted(e => lib.mountApp(e, { role: 'admin' }));
  await until(() => linksPanel(closed.el)?.querySelector('.cice-empty, .cice-link'), 'the links panel');
  assert.match(linksPanel(closed.el).textContent, /closed, so its links no longer open/);
  assert.equal(button(linksPanel(closed.el), 'Make a link'), undefined);
  closed.unmount();
});
