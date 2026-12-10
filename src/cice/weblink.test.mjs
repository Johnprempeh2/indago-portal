// Web link helpers and QR codes. Each QR code is read back with a decoder (jsQR), so a phone camera gets the same link.
import test from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { qrMatrix, qrSvg } from './qr.mjs';
import { checkNewLinks, forgetResponse, groupLinks, linkTokenOf, linksCsv, loadResponse, readableAccent, saveResponse } from './weblink.mjs';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCD-_';

// Draws the matrix with a 4-module quiet zone at 4 pixels a module, as RGBA, and decodes it.
function decode(matrix) {
  const scale = 4;
  const size = (matrix.length + 8) * scale;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  matrix.forEach((cells, row) => cells.forEach((dark, col) => {
    if (!dark) return;
    for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) {
      const at = (((row + 4) * scale + y) * size + (col + 4) * scale + x) * 4;
      pixels[at] = pixels[at + 1] = pixels[at + 2] = 0;
    }
  }));
  return jsQR(pixels, size, size)?.data;
}

test('a QR code reads back as the exact link', () => {
  for (const url of [`https://indago.example.test/s/${TOKEN}`, `http://localhost:5173/demo/s/${TOKEN}`]) {
    const matrix = qrMatrix(url);
    assert.ok(matrix.length >= 21 && matrix.length <= 57, 'a small code, easy to scan from a poster');
    assert.equal(decode(matrix), url);
  }
});

test('the print SVG is black on white with a quiet zone and nothing else', () => {
  const svg = qrSvg(`https://indago.example.test/s/${TOKEN}`, 600);
  const size = qrMatrix(`https://indago.example.test/s/${TOKEN}`).length + 8;
  assert.match(svg, new RegExp(`^<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 ${size} ${size}"`));
  assert.match(svg, /<rect width="\d+" height="\d+" fill="#fff"\/><path fill="#000" d="M4 4h1v1h-1z/);
  assert.doesNotMatch(svg, /<script|href|on\w+=/);
});

test('only a respondent page with a well-formed token is a web link', () => {
  assert.equal(linkTokenOf(`/s/${TOKEN}`), TOKEN);
  assert.equal(linkTokenOf(`/s/${TOKEN}/`), TOKEN);
  assert.equal(linkTokenOf(`/demo/s/${TOKEN}`), TOKEN);
  for (const path of ['/s/short', `/s/${TOKEN}x`, `/s/${TOKEN.slice(0, 31)}!`, `/portal/s/${TOKEN}`, `/s/${TOKEN}/start`, '/portal/indago/surveys', '', undefined]) {
    assert.equal(linkTokenOf(path), null, String(path));
  }
});

test('a respondent\'s place is kept per link, and a device that cannot store still works', () => {
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
  assert.equal(loadResponse(storage, TOKEN), null);
  assert.equal(saveResponse(storage, TOKEN, { responseId: 'r1', resumeKey: 'k', version: 2, test: { answers: { q1: 1 } } }), true);
  assert.deepEqual(loadResponse(storage, TOKEN).test.answers, { q1: 1 });
  assert.equal(loadResponse(storage, 'another-token-another-token-0000'), null);
  map.set(`cice-weblink:${TOKEN}`, '{broken');
  assert.equal(loadResponse(storage, TOKEN), null);
  forgetResponse(storage, TOKEN);
  assert.equal(map.size, 0);
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} };
  assert.equal(saveResponse(full, TOKEN, { responseId: 'r1' }), false);
  assert.equal(saveResponse(undefined, TOKEN, { responseId: 'r1' }), false);
});

test('a client accent is used only where white text on it stays readable', () => {
  assert.equal(readableAccent('#0f5c8c'), '#0F5C8C');
  assert.equal(readableAccent('#123456'), '#123456');
  assert.equal(readableAccent('#FFD400'), null, 'yellow is too light for white text');
  assert.equal(readableAccent('#777777'), null, 'mid grey is under 4.5:1');
  for (const bad of [null, '', 'red', '#fff', '#12345g', 'url(x)']) assert.equal(readableAccent(bad), null);
});

test('single-use links group by batch; open links stand alone', () => {
  const links = [
    { id: 'a', kind: 'open', channel: 'qr', label: 'Poster' },
    { id: 'b', kind: 'single_use', channel: 'web', label: 'List' },
    { id: 'c', kind: 'open', channel: 'qr', label: 'Poster' },
    { id: 'd', kind: 'single_use', channel: 'web', label: 'List' },
    { id: 'e', kind: 'single_use', channel: 'qr', label: 'List' },
  ];
  assert.deepEqual(groupLinks(links).map(g => [g.label, g.kind, g.links.map(l => l.id).join('')]),
    [['Poster', 'open', 'a'], ['List', 'single_use', 'bd'], ['Poster', 'open', 'c'], ['List', 'single_use', 'e']]);
});

test('the links CSV quotes commas and quotes, and cannot start a spreadsheet formula', () => {
  const csv = linksCsv([
    { label: 'Email list, "November"', kind: 'single_use', channel: 'web', url: `https://x.test/s/${TOKEN}`, active: true, responses: 1 },
    { label: '=HYPERLINK("bad")', kind: 'single_use', channel: 'web', url: `https://x.test/s/${TOKEN}`, active: false, responses: 0 },
  ]);
  assert.equal(csv, 'label,kind,channel,url,active,answered\r\n'
    + `"Email list, ""November""",single_use,web,https://x.test/s/${TOKEN},yes,1\r\n`
    + `"'=HYPERLINK(""bad"")",single_use,web,https://x.test/s/${TOKEN},no,0\r\n`);
});

test('a new link needs a label, and a batch takes 1 to 500', () => {
  assert.deepEqual(checkNewLinks({ label: 'Poster', kind: 'open', count: 'x' }), {});
  assert.ok(checkNewLinks({ label: '  ', kind: 'open', count: '1' }).label);
  assert.ok(checkNewLinks({ label: 'x'.repeat(201), kind: 'open', count: '1' }).label);
  for (const count of ['0', '501', '2.5', '', 'ten']) assert.ok(checkNewLinks({ label: 'List', kind: 'single_use', count }).count, count);
  assert.deepEqual(checkNewLinks({ label: 'List', kind: 'single_use', count: '500' }), {});
});
