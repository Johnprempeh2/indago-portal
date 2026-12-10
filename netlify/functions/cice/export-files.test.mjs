import test from 'node:test';
import assert from 'node:assert/strict';
import { exportLayout, toCsv, toSav } from './export-files.mjs';

// Invented survey: no client data.
const definition = {
  schema: 1,
  consent: { text: 'Invented consent text for tests.', gps: true },
  questions: [
    { id: 'q1', type: 'single', text: 'Which branch did you visit?', required: true,
      choices: [{ code: 1, label: 'Branch A' }, { code: 2, label: 'Brānch B' }, { code: 9, label: 'Old branch', hidden: true }] },
    { id: 'q2', type: 'multi', text: 'What did you do there?', choices: [{ code: 1, label: 'Deposit' }, { code: 3, label: 'Loan' }] },
    { id: 'q3', type: 'csat', text: 'How satisfied were you with {{q1}}?', scale: 'standard' },
    { id: 'q4', type: 'single', text: 'Which mattered most?', choices: [], carryForward: { from: 'q2', keep: 'selected' } },
    { id: 'q5', type: 'grid', text: 'Rate each', rows: [{ id: 'r1', label: 'Speed' }, { id: 'r2', label: 'Staff' }],
      scale: { min: 1, max: 5, labels: ['Very poor', 'Very good'] } },
    { id: 'q6', type: 'nps', text: 'How likely are you to recommend us?' },
    { id: 'q7', type: 'scale', text: 'How easy was {{loop}}?', scale: { min: 1, max: 7, labels: ['Very hard', 'Very easy'] } },
    { id: 'q8', type: 'comment', text: 'Anything else about {{loop}}?' },
    { id: 'to', type: 'numeric', text: 'Age' },
    { id: 'q9', type: 'info', text: 'Thank you.' },
  ],
  loops: [{ id: 'L1', label: 'Each thing you did', over: 'q2', questions: ['q7', 'q8'] }],
  rules: [],
  quotas: [],
};

const long = `${'é'.repeat(200)}${'x'.repeat(300)}END`;
const rows = [
  { id: '00000000-0000-4000-8000-000000000001', channel: 'tablet', status: 'complete', version: 1, interviewer: 'Test Ama',
    started_at: new Date('2026-12-01T10:00:00Z'), ended_at: new Date('2026-12-01T10:20:00Z'), gps: { lat: 5.6037, lng: -0.187, accuracy: 12 },
    answers: { q1: 2, q2: [1, 3], q3: 4, q4: 3, q5: { r1: 3, r2: 5 }, q6: 0, L1: { 1: { q7: 6, q8: 'Quick, "fine"' }, 3: { q7: 2, q8: long } }, to: 33.5 } },
  { id: '00000000-0000-4000-8000-000000000002', channel: 'web', status: 'screened_out', version: 1, interviewer: null,
    started_at: new Date('2026-12-02T10:00:00Z'), ended_at: new Date('2026-12-02T10:05:00Z'), gps: null,
    answers: { q1: 9, L1: { 1: { q8: '=HYPERLINK("http://example.test")' } } } },
];

test('the layout gives one variable per question, choice, grid row and loop iteration', () => {
  const layout = exportLayout(definition);
  assert.deepEqual(layout.map(variable => variable.name), [
    'response_id', 'channel', 'status', 'version', 'interviewer', 'started_at', 'ended_at', 'gps_lat', 'gps_lng', 'gps_accuracy',
    'q1', 'q2_1', 'q2_3', 'q3', 'q4', 'q5_r1', 'q5_r2', 'q6', 'q7_1', 'q7_3', 'q8_1', 'q8_3', 'to_2']);
  const byName = Object.fromEntries(layout.map(variable => [variable.name, variable]));
  assert.equal(byName.q3.label, 'How satisfied were you with [q1]?');
  assert.equal(byName.q2_3.label, 'What did you do there?: Loan');
  assert.equal(byName.q7_3.label, 'How easy was [loop]? (Loan)');
  assert.deepEqual(byName.q1.values.map(v => v.value), [1, 2, 9], 'hidden choices keep their value label');
  assert.deepEqual(byName.q4.values.map(v => v.label), ['Deposit', 'Loan'], 'carried-forward choices come from the source');
  assert.deepEqual(byName.q6.values, [{ value: 0, label: 'Not at all likely' }, { value: 10, label: 'Extremely likely' }]);
  assert.deepEqual(byName.q3.values, [{ value: 1, label: 'Very dissatisfied' }, { value: 5, label: 'Very satisfied' }]);
  assert.equal(byName.to_2.label, 'Age', 'an SPSS keyword is renamed');
  assert.equal(exportLayout({ ...definition, consent: { text: 'x', gps: false } }).some(v => v.name.startsWith('gps_')), false);
  assert.deepEqual(layout.map(variable => variable.get(rows[0])).slice(10),
    [2, 1, 1, 4, 3, 3, 5, 0, 6, 2, 'Quick, "fine"', long, 33.5]);
  assert.deepEqual(layout.map(variable => variable.get(rows[1])).slice(10),
    [9, null, null, null, null, null, null, null, null, null, '=HYPERLINK("http://example.test")', null, null]);
});

test('a CSV has a byte-order mark, quotes what it must and never starts a cell with a formula', () => {
  const layout = exportLayout(definition);
  const coded = toCsv(layout, rows).toString('utf8');
  assert.ok(coded.startsWith('\uFEFFresponse_id,channel,status,'));
  const [header, first, second] = coded.slice(1).split('\r\n');
  assert.equal(header.split(',').length, layout.length);
  assert.ok(first.includes(',Tablet,Complete,1,Test Ama,2026-12-01T10:00:00.000Z,'));
  assert.ok(first.includes(',2,1,1,4,3,3,5,0,6,2,"Quick, ""fine""",'));
  assert.ok(second.includes(`,"'=HYPERLINK(""http://example.test"")",`));
  const labelled = toCsv(layout, rows, { labels: true }).toString('utf8').split('\r\n')[1];
  assert.ok(labelled.includes(',Brānch B,Deposit,Loan,4,Loan,3,5,0,'));
  assert.ok(toCsv(layout, rows, { labels: true }).toString('utf8').split('\r\n')[2].includes(',Old branch,,,'));
});

// A small reader for the parts of a .sav file the writer uses: enough to check it reads back as written.
function readSav(buffer) {
  let at = 0;
  const int = () => { const value = buffer.readInt32LE(at); at += 4; return value; };
  const double = () => { const value = buffer.readDoubleLE(at); at += 8; return value; };
  const bytes = length => { const value = buffer.subarray(at, at + length); at += length; return value; };
  const header = { magic: bytes(4).toString(), product: bytes(60).toString().trim(), layout: int(), caseSize: int(),
    compression: int(), weight: int(), cases: int(), bias: double(), date: bytes(9).toString(), time: bytes(8).toString(),
    label: bytes(64).toString().trim() };
  bytes(3);
  const entries = [];
  const labelSets = [];
  const extensions = {};
  for (;;) {
    const type = int();
    if (type === 2) {
      const entry = { width: int(), hasLabel: int(), missing: int(), print: int(), write: int(), name: bytes(8).toString().trim() };
      if (entry.hasLabel) { const length = int(); entry.label = bytes(Math.ceil(length / 4) * 4).subarray(0, length).toString(); }
      entries.push(entry);
    } else if (type === 3) {
      const labels = Array.from({ length: int() }, () => {
        const value = double();
        const length = buffer[at];
        const label = bytes(Math.ceil((length + 1) / 8) * 8).subarray(1, length + 1).toString();
        return { value, label };
      });
      assert.equal(int(), 4);
      labelSets.push({ labels, entries: Array.from({ length: int() }, int) });
    } else if (type === 7) {
      const subtype = int();
      const size = int();
      extensions[subtype] = bytes(size * int());
    } else {
      assert.equal(type, 999);
      int();
      break;
    }
  }
  const data = buffer.subarray(at);
  return { header, entries, labelSets, extensions, data };
}

test('an SPSS file has the dictionary, labels and cases that were written', () => {
  const layout = exportLayout(definition);
  const file = readSav(toSav(layout, rows, { label: 'Branch CSAT Wave 1', now: new Date('2026-12-09T07:05:09Z') }));
  assert.equal(file.header.magic, '$FL2');
  assert.equal(file.header.layout, 2);
  assert.equal(file.header.compression, 0);
  assert.equal(file.header.cases, 2);
  assert.equal(file.header.date, '09 Dec 26');
  assert.equal(file.header.time, '07:05:09');
  assert.equal(file.header.label, 'Branch CSAT Wave 1');
  assert.equal(file.header.caseSize, file.entries.length, 'one 8-byte unit per dictionary entry');
  assert.equal(file.data.length, file.header.cases * file.header.caseSize * 8);

  const names = file.extensions[13].toString().split('\t').map(pair => pair.split('='));
  assert.deepEqual(names.map(pair => pair[1]), layout.map(variable => variable.name));
  const real = file.entries.filter(entry => entry.width !== -1);
  const byShort = new Map(real.map(entry => [entry.name, entry]));
  const entryOf = name => byShort.get(names.find(pair => pair[1] === name)[0]);
  assert.equal(entryOf('q3').label, 'How satisfied were you with [q1]?');
  assert.equal(entryOf('started_at').print, (22 << 16) | (20 << 8), 'times are DATETIME20');
  assert.equal(entryOf('to_2').print, (5 << 16) | (9 << 8) | 1, 'decimals follow the data');
  assert.equal(file.extensions[20].toString(), 'UTF-8');
  assert.equal(file.extensions[3].readInt32LE(28), 65001);

  // The comment for Loan is longer than 255 bytes: a very long string in segments.
  const q8 = entryOf('q8_3');
  assert.equal(q8.width, 255);
  assert.match(file.extensions[14].toString(), new RegExp(`^${q8.name}=00${Buffer.byteLength(long)}\\0\\t$`));

  const q1Index = file.entries.indexOf(entryOf('q1')) + 1;
  const q1Labels = file.labelSets.find(set => set.entries.includes(q1Index)).labels;
  assert.deepEqual(q1Labels, [{ value: 1, label: 'Branch A' }, { value: 2, label: 'Brānch B' }, { value: 9, label: 'Old branch' }]);

  // Read the cases back: numbers, system-missing, and the long string joined from its segments.
  const caseBytes = file.header.caseSize * 8;
  const offsetOf = entry => file.entries.indexOf(entry) * 8;
  const numberAt = (r, name) => file.data.readDoubleLE(r * caseBytes + offsetOf(entryOf(name)));
  assert.equal(numberAt(0, 'q1'), 2);
  assert.equal(numberAt(0, 'q2_3'), 1);
  assert.equal(numberAt(1, 'q2_3'), -Number.MAX_VALUE, 'unanswered is system-missing');
  assert.equal(numberAt(0, 'started_at'), Date.parse('2026-12-01T10:00:00Z') / 1000 + 12_219_379_200);
  const start = offsetOf(q8);
  const stored = file.data.subarray(start, offsetOf(entryOf('to_2')));
  const segments = [];
  for (let s = 0; s < stored.length; s += 256) segments.push(stored.subarray(s, s + 255));
  assert.equal(Buffer.concat(segments).toString('utf8').trimEnd(), long);
});

test('an empty survey still makes valid files', () => {
  const layout = exportLayout({ schema: 1, questions: [], consent: { text: 'x', gps: false } });
  assert.equal(toCsv(layout, []).toString('utf8'), '\uFEFFresponse_id,channel,status,version,interviewer,started_at,ended_at\r\n');
  const file = readSav(toSav(layout, []));
  assert.equal(file.header.cases, 0);
  assert.equal(file.data.length, 0);
});
