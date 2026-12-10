import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { reportModel } from './report.mjs';
import { toPptx } from './report-pptx.mjs';
import { toPdf, winAnsi, wrap } from './report-pdf.mjs';
import { crc32, zip } from './zip.mjs';
import { handleCice } from './api.mjs';
import { unzipSync as unzip } from './report.test-helpers.mjs';

// Invented survey and answers only.
const definition = {
  schema: 1,
  questions: [
    { id: 'branch', type: 'single', text: 'Which branch did you visit?',
      choices: [{ code: 1, label: 'Branch A' }, { code: 2, label: 'Branch B & <C>' }, { code: 3, label: 'Branch D' }] },
    { id: 'sat', type: 'csat', text: 'How satisfied were you?', scale: 'standard' },
    { id: 'rec', type: 'nps', text: 'How likely are you to recommend us?' },
    { id: 'why', type: 'comment', text: 'Why?' },
  ],
  rules: [], quotas: [], loops: [],
  consent: { text: 'Invented consent text.', gps: false },
};
const survey = { name: 'Branch CSAT', service: 'Retail', wave: 'Wave 1' };
const many = (count, answers) => Array.from({ length: count }, () => ({ ...answers }));
// Branch A: 40 happy. Branch B: 35 unhappy. Branch D: 10, with scores (CSAT 70%, NPS +40) that must never leave the server.
const rows = [...many(40, { branch: 1, sat: 5, rec: 10 }), ...many(35, { branch: 2, sat: 1, rec: 0 }),
  ...many(7, { branch: 3, sat: 5, rec: 9 }), ...many(3, { branch: 3, sat: 1, rec: 0 })];
const now = new Date('2026-12-09T10:00:00Z');

test('the zip writer round-trips files, and the crc matches the standard check value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const files = unzip(zip([{ name: 'a.txt', data: 'hello' }, { name: 'b/c.bin', data: Buffer.from([0, 1, 2]) }]));
  assert.deepEqual(Object.keys(files), ['a.txt', 'b/c.bin']);
  assert.equal(files['a.txt'].toString(), 'hello');
});

test('the report model carries the dashboard numbers and holds cuts under 30', () => {
  const model = reportModel({ survey, version: 2, definition, rows, now });
  assert.equal(model.base, 85);
  assert.equal(model.date, '9 December 2026');
  assert.deepEqual(model.measures.map(m => m.key), ['csat', 'nps']);
  assert.deepEqual(model.headline.map(item => [item.key, item.text]), [['csat', '55%'], ['nps', '+10']]);
  assert.deepEqual(model.nps, { promoters: 55, passives: 0, detractors: 45, n: 85 });
  const [section] = model.sections;
  assert.equal(section.id, 'branch');
  assert.deepEqual(section.rows.map(row => [row.label, row.base, row.held, row.values]), [
    ['Branch A', 40, false, { csat: 100, nps: 100 }],
    ['Branch B & <C>', 35, false, { csat: 0, nps: -100 }],
    ['Branch D', 10, true, { csat: null, nps: null }],
  ]);
});

test('client viewers get the complementary hold in the report too', () => {
  const model = reportModel({ survey, version: 2, definition, rows, complementary: true, now });
  assert.deepEqual(model.sections[0].rows.map(row => row.held), [false, true, true]);
  assert.deepEqual(model.sections[0].rows[1].values, { csat: null, nps: null });
});

test('the PowerPoint file has native charts with their data in an embedded workbook, and no held score', () => {
  const files = unzip(toPptx(reportModel({ survey, version: 2, definition, rows, now })));
  const names = Object.keys(files);
  assert.equal(names[0], '[Content_Types].xml');
  for (const part of ['ppt/presentation.xml', 'ppt/slideMasters/slideMaster1.xml', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/theme/theme1.xml',
    'docProps/core.xml', '_rels/.rels']) assert.ok(names.includes(part), part);
  assert.equal(names.filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length, 4);
  const types = files['[Content_Types].xml'].toString();
  for (const name of names.filter(name => /^ppt\/(slides|charts)\/[^/]+\.xml$/.test(name))) assert.ok(types.includes(`PartName="/${name}"`), name);

  const chart = files['ppt/charts/chart2.xml'].toString();
  assert.match(chart, /<c:grouping val="clustered"\/>/);
  assert.match(chart, /<c:externalData r:id="rId1">/);
  assert.match(chart, /Branch B &amp; &lt;C&gt; \(n=35\)/);
  assert.match(chart, /<c:v>-100<\/c:v>/);
  assert.match(chart, /<c:min val="-100"\/>/);
  // Branch D is held: its scores are not in the chart or its workbook.
  assert.doesNotMatch(chart, /<c:v>(70|40)<\/c:v>/);
  assert.doesNotMatch(chart, /<c:pt idx="2"><c:v>-?\d/);
  assert.match(files['ppt/charts/_rels/chart2.xml.rels'].toString(), /Microsoft_Excel_Worksheet2\.xlsx/);
  const sheet = unzip(files['ppt/embeddings/Microsoft_Excel_Worksheet2.xlsx'])['xl/worksheets/sheet1.xml'].toString();
  assert.match(sheet, /<c r="A4" t="inlineStr"><is><t>Branch D \(n=10\), held<\/t><\/is><\/c><\/row>/);
  assert.match(sheet, /<c r="C3"><v>-100<\/v><\/c>/);
  assert.doesNotMatch(sheet, /<v>(70|40)<\/v>/);
  assert.match(files['ppt/slides/slide1.xml'].toString(), /<a:t>Branch CSAT<\/a:t>/);
});

test('a survey with no rating question still gives a report, with no charts', () => {
  const plain = { ...definition, questions: definition.questions.filter(question => ['branch', 'why'].includes(question.id)) };
  const files = unzip(toPptx(reportModel({ survey, version: 1, definition: plain, rows, now })));
  assert.equal(Object.keys(files).some(name => name.startsWith('ppt/charts/')), false);
  assert.match(files['ppt/slides/slide2.xml'].toString(), /no CSAT, loyalty or NPS question/);
  assert.match(toPdf(reportModel({ survey, version: 1, definition: plain, rows, now })).toString('latin1'), /\/Count 3/);
});

test('the PDF is well formed, its cross-reference offsets point at its objects, and held scores are not drawn', () => {
  const bytes = toPdf(reportModel({ survey, version: 2, definition, rows, now }));
  const text = bytes.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.match(text, /\/Count 4/);
  const xrefAt = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.ok(text.startsWith('xref', xrefAt));
  const offsets = [...text.slice(xrefAt).matchAll(/(\d{10}) 00000 n /g)].map(match => Number(match[1]));
  offsets.forEach((offset, index) => assert.ok(text.startsWith(`${index + 1} 0 obj`, offset), `object ${index + 1}`));
  const drawn = [...text.matchAll(/stream\n([\s\S]*?)\nendstream/g)]
    .map(match => inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1')).join('\n');
  const shown = [...drawn.matchAll(/<([0-9a-f]*)> Tj/g)].map(match => Buffer.from(match[1], 'hex').toString('latin1'));
  assert.ok(shown.includes('+10'));
  assert.ok(shown.includes('-100'));
  assert.ok(shown.includes('Branch D (n=10), held'));
  assert.equal(shown.includes('70%'), false);
  assert.equal(shown.includes('+40'), false);
});

test('PDF text keeps Latin-1 and Windows-1252 letters, drops accents it cannot show, and wraps', () => {
  assert.deepEqual(winAnsi('Café “ok” – ē Ɛ'), [...Buffer.from('Caf\xe9 \x93ok\x94 \x96 e ?', 'latin1')]);
  assert.deepEqual(wrap('one two three four', 10, 40), ['one two', 'three', 'four']);
  assert.deepEqual(wrap('abcdefghijklmnop', 10, 30).join(''), 'abcdefghijklmnop');
});

test('the report routes refuse a bad format, and other roles', async () => {
  const call = async (role, path) => {
    const request = new Request(`https://example.test/api/cice/${path}`);
    const response = await handleCice(request, { query: async () => ({ rows: [] }) }, { id: 'm', role }, path.split('?')[0]);
    return response.status;
  };
  const id = '00000000-0000-4000-8000-000000000001';
  assert.equal(await call('researcher', `surveys/${id}/report?format=docx`), 400);
  assert.equal(await call('researcher', `surveys/${id}/report?format=pdf`), 404);
  assert.equal(await call('interviewer', `surveys/${id}/report?format=pdf`), 403);
  assert.equal(await call('client_viewer', `surveys/${id}/report?format=pdf`), 403);
  assert.equal(await call('researcher', `client/surveys/${id}/report?format=pdf`), 403);
  assert.equal(await call('client_viewer', `client/surveys/${id}/report?format=xls`), 400);
  assert.equal(await call('client_viewer', `client/surveys/${id}/report?format=pptx`), 404);
});
