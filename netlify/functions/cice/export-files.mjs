import { choicesOf, loopFor, scaleFor } from '../../../src/cice/logic.mjs';

// Export files for a CICE survey (contract "API shape" draft 3 on GRE-7883, sections 4 and 6, "Exports"): the
// variables a locked definition gives, a CSV writer and an SPSS .sav writer. Both writers are ours; no outside code.

const STATUSES = [[1, 'complete', 'Complete'], [2, 'screened_out', 'Screened out'], [3, 'over_quota', 'Over quota']];
const CHANNELS = [[1, 'tablet', 'Tablet'], [2, 'web', 'Web link'], [3, 'qr', 'QR code']];
const RATINGS = new Set(['scale', 'nps', 'csat', 'ces', 'loyalty']);
// SPSS keywords cannot be variable names.
const RESERVED = new Set(['all', 'and', 'by', 'eq', 'ge', 'gt', 'le', 'lt', 'ne', 'not', 'or', 'to', 'with']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const codeName = code => String(code).replace('-', 'm');
// Labels drop the pipe markers, so `{{q1}}` reads as [q1].
const labelText = text => String(text ?? '').replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, '[$1]').replace(/\s+/g, ' ').trim();

function namer() {
  const taken = new Set();
  return base => {
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()) || RESERVED.has(name.toLowerCase()); n += 1) name = `${base}_${n}`;
    taken.add(name.toLowerCase());
    return name;
  };
}

const endLabels = scale => (scale && Array.isArray(scale.labels) ? [[scale.min, scale.labels[0]], [scale.max, scale.labels[1]]]
  .filter(([value, label]) => Number.isFinite(value) && typeof label === 'string' && label.trim()) : [])
  .map(([value, label]) => ({ value, label }));

// One variable per column: { name, label, type: number | string | time, measure, values?, csvText?, get(row) }.
// `values` are SPSS value labels. `csvText` maps a value to the text a "labels" CSV shows; `always` uses it in both CSVs.
// Rows are response rows: { id, channel, status, version, interviewer, started_at, ended_at, gps, answers }.
export function exportLayout(def) {
  const name = namer();
  const text = pairs => new Map(pairs.map(pair => [pair[0], pair[2]]));
  const meta = [
    { name: name('response_id'), label: 'Response ID', type: 'string', get: row => row.id },
    { name: name('channel'), label: 'Channel', type: 'number', measure: 'nominal', always: true,
      values: CHANNELS.map(([value, , label]) => ({ value, label })), csvText: text(CHANNELS),
      get: row => CHANNELS.find(item => item[1] === row.channel)?.[0] ?? null },
    { name: name('status'), label: 'Status', type: 'number', measure: 'nominal', always: true,
      values: STATUSES.map(([value, , label]) => ({ value, label })), csvText: text(STATUSES),
      get: row => STATUSES.find(item => item[1] === row.status)?.[0] ?? null },
    { name: name('version'), label: 'Survey version', type: 'number', measure: 'nominal', get: row => number(row.version) },
    { name: name('interviewer'), label: 'Interviewer', type: 'string', get: row => row.interviewer ?? null },
    { name: name('started_at'), label: 'Started (UTC)', type: 'time', get: row => row.started_at ?? null },
    { name: name('ended_at'), label: 'Ended (UTC)', type: 'time', get: row => row.ended_at ?? null },
  ];
  if (def?.consent?.gps === true) {
    for (const [key, label] of [['lat', 'GPS latitude'], ['lng', 'GPS longitude'], ['accuracy', 'GPS accuracy (metres)']]) {
      meta.push({ name: name(`gps_${key}`), label, type: 'number', measure: 'scale', get: row => number(row.gps?.[key]) });
    }
  }

  const variables = [...meta];
  for (const question of Array.isArray(def?.questions) ? def.questions.filter(isObject) : []) {
    const loop = loopFor(def, question.id);
    const title = labelText(question.text) || question.id;
    for (const round of loop ? loop.iterations : [null]) {
      const suffix = round ? `_${codeName(round.code)}` : '';
      const tail = round ? ` (${labelText(round.label)})` : '';
      const answer = row => (round ? row.answers?.[loop.id]?.[String(round.code)]?.[question.id] : row.answers?.[question.id]);
      const add = (base, label, more) => variables.push({ name: name(`${base}${suffix}`), label: `${label}${tail}`, ...more });
      const type = question.type;
      if (type === 'single' || type === 'dropdown') {
        const choices = choicesOf(def, question.id);
        add(question.id, title, { type: 'number', measure: 'nominal', values: choices.map(c => ({ value: c.code, label: c.label })),
          csvText: new Map(choices.map(c => [c.code, c.label])), get: row => number(answer(row)) });
      } else if (type === 'multi') {
        for (const choice of choicesOf(def, question.id)) {
          add(`${question.id}_${codeName(choice.code)}`, `${title}: ${labelText(choice.label)}`, {
            type: 'number', measure: 'nominal', values: [{ value: 0, label: 'Not selected' }, { value: 1, label: 'Selected' }],
            csvText: new Map([[0, ''], [1, choice.label]]),
            get: row => { const picked = answer(row); return Array.isArray(picked) ? Number(picked.includes(choice.code)) : null; },
          });
        }
      } else if (type === 'grid') {
        for (const gridRow of Array.isArray(question.rows) ? question.rows.filter(isObject) : []) {
          add(`${question.id}_${gridRow.id}`, `${title}: ${labelText(gridRow.label)}`, {
            type: 'number', measure: 'ordinal', values: endLabels(scaleFor(question)),
            get: row => { const grid = answer(row); return isObject(grid) ? number(grid[gridRow.id]) : null; },
          });
        }
      } else if (RATINGS.has(type)) {
        add(question.id, title, { type: 'number', measure: 'ordinal', values: endLabels(scaleFor(question)), get: row => number(answer(row)) });
      } else if (type === 'numeric') {
        add(question.id, title, { type: 'number', measure: 'scale', get: row => number(answer(row)) });
      } else if (type === 'text' || type === 'comment') {
        add(question.id, title, { type: 'string', get: row => { const value = answer(row); return typeof value === 'string' ? value : null; } });
      }
    }
  }
  return variables;
}

// ---------- CSV ----------

const timeText = value => (value ? new Date(value).toISOString() : '');
// Text from respondents and researchers never starts a cell with a spreadsheet formula.
const safeText = value => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
const quote = value => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

function csvCell(variable, value, labels) {
  if (value === null || value === undefined) return '';
  if (variable.type === 'time') return timeText(value);
  if (variable.csvText && (labels || variable.always)) {
    const shown = variable.csvText.get(value);
    if (shown !== undefined) return safeText(shown);
  }
  return variable.type === 'number' ? String(value) : safeText(String(value));
}

// UTF-8 with a byte-order mark, so Excel reads accents and other scripts. `labels` writes choice labels, not codes.
export function toCsv(layout, rows, { labels = false } = {}) {
  const lines = [layout.map(variable => variable.name).join(',')];
  for (const row of rows) lines.push(layout.map(variable => quote(csvCell(variable, variable.get(row), labels))).join(','));
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}

// ---------- SPSS .sav ----------
// An uncompressed little-endian system file, UTF-8. Strings longer than 255 bytes are stored as "very long strings":
// segments of 256 bytes holding 255 bytes each, one segment for every 252 bytes of width.

const SYSMIS = -Number.MAX_VALUE;
const LOWEST = -1.7976931348623155e308;
// Seconds from the SPSS calendar start (14 October 1582) to 1 January 1970.
const SPSS_EPOCH = 12_219_379_200;
const FORMAT = { A: 1, F: 5, DATETIME: 22 };
const MEASURE = { nominal: 1, ordinal: 2, scale: 3 };
const MAX_WIDTH = 32_767;

const format = (type, width, decimals = 0) => (type << 16) | (Math.min(width, 255) << 8) | decimals;
const roundUp = (value, unit) => Math.ceil(value / unit) * unit;

// UTF-8 bytes of `value`, cut at `max` bytes without splitting a character.
function utf8(value, max) {
  const bytes = Buffer.from(String(value), 'utf8');
  if (bytes.length <= max) return bytes;
  let end = max;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end);
}

class Writer {
  constructor() { this.parts = []; }
  int(...values) { for (const value of values) { const b = Buffer.alloc(4); b.writeInt32LE(value); this.parts.push(b); } }
  double(value) { const b = Buffer.alloc(8); b.writeDoubleLE(value); this.parts.push(b); }
  bytes(buffer) { this.parts.push(buffer); }
  // `value` as exactly `length` bytes, padded with `fill`.
  fixed(value, length, fill = ' ') {
    const b = Buffer.alloc(length, fill);
    (Buffer.isBuffer(value) ? value : utf8(value, length)).copy(b, 0, 0, length);
    this.parts.push(b);
  }
  done() { return Buffer.concat(this.parts); }
}

const segmentsOf = width => (width > 255 ? Math.ceil(width / 252) : 1);
const segmentWidth = (width, index, count) => (count === 1 ? width : index < count - 1 ? 255 : width - (count - 1) * 252);

function decimalsOf(values) {
  let most = 0;
  for (const value of values) {
    if (value === null || Number.isInteger(value)) continue;
    const digits = (String(value).split('.')[1] ?? '').replace(/e.*$/i, '').length;
    most = Math.max(most, Math.min(digits, 6));
  }
  return most;
}

// Short (8-byte) names, unique, upper case. Long names carry the real ones.
function shortNamer() {
  const taken = new Set();
  let counter = 0;
  return preferred => {
    let short = preferred?.toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 8);
    while (!short || !/^[A-Z]/.test(short) || taken.has(short) || RESERVED.has(short.toLowerCase())) {
      counter += 1;
      short = `V${counter.toString(36).toUpperCase()}`.slice(0, 8);
    }
    taken.add(short);
    return short;
  };
}

export function toSav(layout, rows, { label = '', now = new Date() } = {}) {
  const shortName = shortNamer();
  const columns = layout.map(variable => {
    const cells = rows.map(row => {
      const value = variable.get(row);
      if (value === null || value === undefined) return null;
      if (variable.type === 'time') {
        const ms = new Date(value).getTime();
        return Number.isFinite(ms) ? ms / 1000 + SPSS_EPOCH : null;
      }
      return variable.type === 'string' ? utf8(value, MAX_WIDTH) : value;
    });
    const width = variable.type === 'string' ? Math.max(1, ...cells.map(cell => cell?.length ?? 0)) : 0;
    const segments = width ? segmentsOf(width) : 1;
    return {
      variable, cells, width, segments,
      short: shortName(variable.name),
      ghosts: Array.from({ length: segments - 1 }, () => shortName(null)),
      decimals: variable.type === 'number' ? decimalsOf(cells) : 0,
    };
  });

  const out = new Writer();
  // Every dictionary entry takes 8 bytes of each case; strings take one entry per 8 bytes of each segment.
  let entries = 0;
  const entryIndex = new Map();
  for (const column of columns) {
    entryIndex.set(column, entries + 1);
    if (!column.width) entries += 1;
    else for (let s = 0; s < column.segments; s += 1) entries += roundUp(segmentWidth(column.width, s, column.segments), 8) / 8;
  }

  // File header.
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const two = value => String(value).padStart(2, '0');
  out.fixed('$FL2', 4);
  out.fixed('@(#) SPSS DATA FILE - Indago CICE', 60);
  out.int(2, entries, 0, 0, rows.length);
  out.double(100);
  out.fixed(`${two(now.getUTCDate())} ${months[now.getUTCMonth()]} ${two(now.getUTCFullYear() % 100)}`, 9);
  out.fixed(`${two(now.getUTCHours())}:${two(now.getUTCMinutes())}:${two(now.getUTCSeconds())}`, 8);
  out.fixed(label, 64);
  out.fixed('', 3, 0);

  // Variable records.
  const blank = count => { for (let i = 0; i < count; i += 1) { out.int(2, -1, 0, 0, 0, 0); out.fixed('', 8); } };
  for (const column of columns) {
    const { variable, width } = column;
    const printFormat = variable.type === 'string' ? format(FORMAT.A, Math.min(width, 255))
      : variable.type === 'time' ? format(FORMAT.DATETIME, 20) : format(FORMAT.F, 8 + column.decimals, column.decimals);
    const labelBytes = utf8(variable.label, 255);
    out.int(2, width ? Math.min(width, 255) : 0, labelBytes.length ? 1 : 0, 0, printFormat, printFormat);
    out.fixed(column.short, 8);
    if (labelBytes.length) {
      out.int(labelBytes.length);
      out.fixed(labelBytes, roundUp(labelBytes.length, 4), 0);
    }
    if (width) {
      blank(Math.min(roundUp(segmentWidth(width, 0, column.segments), 8) / 8 - 1, 31));
      for (let s = 1; s < column.segments; s += 1) {
        const ghostWidth = segmentWidth(width, s, column.segments);
        const ghostFormat = format(FORMAT.A, ghostWidth);
        out.int(2, ghostWidth, 0, 0, ghostFormat, ghostFormat);
        out.fixed(column.ghosts[s - 1], 8);
        blank(Math.min(roundUp(ghostWidth, 8) / 8 - 1, 31));
      }
    }
  }

  // Value labels, numeric variables only.
  for (const column of columns) {
    const values = column.variable.type === 'number' ? (column.variable.values ?? []) : [];
    if (!values.length) continue;
    out.int(3, values.length);
    for (const { value, label: text } of values) {
      out.double(value);
      const bytes = utf8(labelText(text), 120);
      const record = Buffer.alloc(roundUp(bytes.length + 1, 8), ' ');
      record[0] = bytes.length;
      bytes.copy(record, 1);
      out.bytes(record);
    }
    out.int(4, 1, entryIndex.get(column));
  }

  const extension = (subtype, size, body) => { out.int(7, subtype, size, body.length / size); out.bytes(body); };
  // Machine integer info: SPSS 20, IEEE floats, little-endian, UTF-8 (code page 65001).
  const integers = Buffer.alloc(32);
  [20, 0, 0, -1, 1, 1, 2, 65001].forEach((value, i) => integers.writeInt32LE(value, i * 4));
  extension(3, 4, integers);
  const floats = Buffer.alloc(24);
  [SYSMIS, Number.MAX_VALUE, LOWEST].forEach((value, i) => floats.writeDoubleLE(value, i * 8));
  extension(4, 8, floats);
  // Measure level, display width and alignment, once per segment.
  const display = [];
  for (const column of columns) {
    const measure = MEASURE[column.variable.measure] ?? (column.variable.type === 'string' ? MEASURE.nominal : MEASURE.scale);
    const shown = column.variable.type === 'time' ? 20 : column.width ? Math.min(Math.max(column.width, 8), 40) : 8;
    for (let s = 0; s < column.segments; s += 1) display.push(measure, shown, column.width ? 0 : 1);
  }
  const displayBytes = Buffer.alloc(display.length * 4);
  display.forEach((value, i) => displayBytes.writeInt32LE(value, i * 4));
  extension(11, 4, displayBytes);
  extension(13, 1, Buffer.from(columns.map(column => `${column.short}=${column.variable.name}`).join('\t'), 'utf8'));
  const long = columns.filter(column => column.segments > 1);
  if (long.length) extension(14, 1, Buffer.from(long.map(column => `${column.short}=${String(column.width).padStart(5, '0')}\0\t`).join(''), 'utf8'));
  extension(20, 1, Buffer.from('UTF-8'));
  out.int(999, 0);

  // Cases.
  for (let r = 0; r < rows.length; r += 1) {
    for (const column of columns) {
      const cell = column.cells[r];
      if (!column.width) { out.double(cell === null ? SYSMIS : cell); continue; }
      const bytes = cell ?? Buffer.alloc(0);
      for (let s = 0; s < column.segments; s += 1) {
        const room = roundUp(segmentWidth(column.width, s, column.segments), 8);
        out.fixed(column.segments === 1 ? bytes : bytes.subarray(s * 255, s * 255 + 255), room);
      }
    }
  }
  return out.done();
}
