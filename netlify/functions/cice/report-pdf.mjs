import { deflateSync } from 'node:zlib';
import { COLOURS, baseText, formatValue, holdText, rowLabel } from './report-pptx.mjs';

// The wave report as a PDF: the same pages as the PowerPoint file, drawn with the standard Helvetica fonts (no font
// files to embed). Our own writer: no new dependency. A4 landscape, in points; the helpers take y from the top.

const PAGE = { w: 842, h: 595 };
const MARGIN = 50;

// Helvetica and Helvetica-Bold widths (1/1000 em) for characters 32 to 126, from the standard font metrics.
const WIDTHS = {
  regular: [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556,
    222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584],
  bold: [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667,
    778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278,
    278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584],
};

// Windows-1252 (WinAnsiEncoding) places of the characters outside Latin-1.
const WIN_ANSI = new Map([['€', 0x80], ['‚', 0x82], ['ƒ', 0x83], ['„', 0x84], ['…', 0x85], ['†', 0x86], ['‡', 0x87], ['ˆ', 0x88],
  ['‰', 0x89], ['Š', 0x8a], ['‹', 0x8b], ['Œ', 0x8c], ['Ž', 0x8e], ['‘', 0x91], ['’', 0x92], ['“', 0x93], ['”', 0x94], ['•', 0x95],
  ['–', 0x96], ['—', 0x97], ['˜', 0x98], ['™', 0x99], ['š', 0x9a], ['›', 0x9b], ['œ', 0x9c], ['ž', 0x9e], ['Ÿ', 0x9f]]);

// Text as Windows-1252 bytes. A letter the fonts do not have loses its accent, or becomes "?".
export function winAnsi(text) {
  const bytes = [];
  for (const char of String(text ?? '').replace(/[\r\n\t]+/g, ' ')) {
    const code = char.codePointAt(0);
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) bytes.push(code);
    else if (WIN_ANSI.has(char)) bytes.push(WIN_ANSI.get(char));
    else {
      const plain = char.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      bytes.push(...(plain && plain !== char ? winAnsi(plain) : [0x3f]));
    }
  }
  return bytes;
}

export const textWidth = (text, size, bold = false) => winAnsi(text)
  .reduce((all, byte) => all + (byte >= 32 && byte <= 126 ? WIDTHS[bold ? 'bold' : 'regular'][byte - 32] : 556), 0) * size / 1000;

// Lines of at most `width` points; a word longer than a line is cut.
export function wrap(text, size, width, bold = false) {
  const lines = [];
  let line = '';
  for (const word of String(text ?? '').split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (textWidth(next, size, bold) <= width) { line = next; continue; }
    if (line) lines.push(line);
    let rest = word;
    while (textWidth(rest, size, bold) > width && rest.length > 1) {
      let cut = rest.length - 1;
      while (cut > 1 && textWidth(rest.slice(0, cut), size, bold) > width) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
}

const rgb = hex => [0, 2, 4].map(index => (parseInt(hex.slice(index, index + 2), 16) / 255).toFixed(3)).join(' ');
const num = value => Number(value.toFixed(2));

class Page {
  ops = [];

  text(x, y, value, { size = 12, bold = false, colour = COLOURS.ink, align = 'left' } = {}) {
    const width = textWidth(value, size, bold);
    const left = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
    const hex = winAnsi(value).map(byte => byte.toString(16).padStart(2, '0')).join('');
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb(colour)} rg ${num(left)} ${num(PAGE.h - y - size * 0.8)} Td <${hex}> Tj ET`);
  }

  // Wrapped text; returns the y below it.
  paragraph(x, y, value, width, options = {}) {
    const size = options.size ?? 12;
    const lines = wrap(value, size, width, options.bold).slice(0, options.maxLines ?? Infinity);
    lines.forEach((line, index) => this.text(x, y + index * size * 1.3, line, options));
    return y + lines.length * size * 1.3;
  }

  rect(x, y, w, h, colour) {
    this.ops.push(`${rgb(colour)} rg ${num(x)} ${num(PAGE.h - y - h)} ${num(w)} ${num(h)} re f`);
  }

  line(x1, y1, x2, y2, colour, width = 0.5) {
    this.ops.push(`${rgb(colour)} RG ${width} w ${num(x1)} ${num(PAGE.h - y1)} m ${num(x2)} ${num(PAGE.h - y2)} l S`);
  }
}

function heading(page, title, sub) {
  page.rect(0, 0, PAGE.w, 8, COLOURS.navy);
  page.text(MARGIN, 32, title, { size: 22, bold: true, colour: COLOURS.navy });
  if (sub) page.text(MARGIN, 62, sub, { size: 12, colour: COLOURS.muted });
}
const footnote = (page, text) => page.paragraph(MARGIN, PAGE.h - 44, text, PAGE.w - 2 * MARGIN, { size: 9, colour: COLOURS.muted, maxLines: 2 });

function legend(page, x, y, items) {
  let left = x;
  for (const item of items) {
    page.rect(left, y + 1, 9, 9, item.colour);
    page.text(left + 13, y, item.name, { size: 10 });
    left += 13 + textWidth(item.name, 10) + 18;
  }
}

// Grouped columns, one group per row of the section and one column per measure. Held values are left out.
function columns(page, model, section, box) {
  const values = section.rows.flatMap(row => model.measures.map(m => row.values[m.key])).filter(value => value !== null);
  const min = values.some(value => value < 0) ? -100 : 0;
  const step = min < 0 ? 50 : 20;
  const plot = { x: box.x + 34, y: box.y + 36, w: box.w - 34, h: box.h - 36 - 44 };
  const yOf = value => plot.y + plot.h * (100 - value) / (100 - min);
  legend(page, plot.x, box.y, model.measures.map(m => ({ name: m.axis, colour: COLOURS[m.key] })));
  for (let tick = min; tick <= 100; tick += step) {
    page.line(plot.x, yOf(tick), plot.x + plot.w, yOf(tick), COLOURS.line, tick === 0 ? 1 : 0.5);
    page.text(plot.x - 6, yOf(tick) - 4, String(tick), { size: 8, colour: COLOURS.muted, align: 'right' });
  }
  const group = plot.w / section.rows.length;
  const bar = Math.min(40, (group * 0.75) / model.measures.length);
  section.rows.forEach((row, index) => {
    const left = plot.x + index * group + (group - bar * model.measures.length) / 2;
    model.measures.forEach((measure, place) => {
      const value = row.values[measure.key];
      if (value === null) return;
      const top = Math.min(yOf(value), yOf(0));
      page.rect(left + place * bar, top, bar - 1, Math.abs(yOf(value) - yOf(0)), COLOURS[measure.key]);
      const label = formatValue(measure.key, value);
      const size = bar < 18 ? 7 : 9;
      page.text(left + place * bar + bar / 2, value < 0 ? yOf(value) + 2 : yOf(value) - size - 2, label, { size, align: 'center' });
    });
    if (row.held) page.text(plot.x + index * group + group / 2, yOf(0) - 14, 'Held', { size: 9, colour: COLOURS.muted, align: 'center' });
    wrap(rowLabel(row), 8, group - 4).slice(0, 4).forEach((line, lineIndex) =>
      page.text(plot.x + index * group + group / 2, plot.y + plot.h + 6 + lineIndex * 10, line, { size: 8, align: 'center' }));
  });
}

export function pagesOf(model) {
  const pages = [];
  const cover = new Page();
  cover.rect(0, 0, PAGE.w, 14, COLOURS.navy);
  let y = cover.paragraph(MARGIN + 10, 170, model.title, PAGE.w - 2 * MARGIN - 20, { size: 34, bold: true, colour: COLOURS.navy, maxLines: 3 });
  y = cover.paragraph(MARGIN + 10, y + 14, model.subtitle, PAGE.w - 2 * MARGIN - 20, { size: 18 });
  for (const line of [`Wave report, version ${model.version} · ${model.date}`, baseText(model), holdText(model)]) {
    y = cover.paragraph(MARGIN + 10, y + 12, line, PAGE.w - 2 * MARGIN - 20, { size: 12, colour: COLOURS.muted });
  }
  pages.push(cover);

  const headline = new Page();
  heading(headline, 'Headline scores', baseText(model));
  if (!model.measures.length) {
    headline.paragraph(MARGIN, 120, 'This survey has no CSAT, loyalty or NPS question, so the report has no scores.', PAGE.w - 2 * MARGIN, { size: 14 });
  } else {
    const width = (PAGE.w - 2 * MARGIN) / model.headline.length;
    model.headline.forEach((item, index) => {
      const x = MARGIN + index * width;
      headline.rect(x, 100, width - 14, 150, COLOURS.tile);
      headline.text(x + 14, 114, item.name, { size: 14, bold: true, colour: COLOURS[item.key] });
      headline.text(x + 14, 142, item.held ? 'Held' : item.text, { size: 34, bold: true });
      headline.paragraph(x + 14, 196, item.held ? `Only ${item.n} ratings, fewer than ${model.minBase}` : `${item.detail} · n=${item.n}`,
        width - 42, { size: 10, colour: COLOURS.muted, maxLines: 3 });
    });
    if (model.nps) {
      headline.text(MARGIN, 290, `How the NPS is made up (n=${model.nps.n})`, { size: 13, bold: true });
      const parts = [['Promoters (9-10)', 'promoters'], ['Passives (7-8)', 'passives'], ['Detractors (0-6)', 'detractors']];
      let left = MARGIN;
      const full = PAGE.w - 2 * MARGIN;
      for (const [, key] of parts) {
        const w = full * model.nps[key] / 100;
        headline.rect(left, 316, w, 40, COLOURS[key]);
        if (w >= 30) headline.text(left + w / 2, 330, `${model.nps[key]}%`, { size: 11, bold: true, colour: 'FFFFFF', align: 'center' });
        left += w;
      }
      legend(headline, MARGIN, 368, parts.map(([name, key]) => ({ name, colour: COLOURS[key] })));
    }
  }
  footnote(headline, holdText(model));
  pages.push(headline);

  if (model.measures.length) {
    for (const section of model.sections.filter(item => item.rows.length)) {
      const page = new Page();
      heading(page, wrap(section.label, 22, PAGE.w - 2 * MARGIN, true)[0] ?? '', `Scores by answer · ${baseText(model)}`);
      columns(page, model, section, { x: MARGIN, y: 92, w: PAGE.w - 2 * MARGIN, h: 420 });
      const held = section.rows.filter(row => row.held).map(row => row.label);
      footnote(page, held.length ? `Held (fewer than ${model.minBase} ratings, or held so a held group cannot be worked out): ${held.join(', ')}.`
        : holdText(model));
      pages.push(page);
    }
  }

  const notes = new Page();
  heading(notes, 'How to read this report');
  y = 90;
  for (const line of [
    'CSAT: the % of ratings in the top two points of the satisfaction scale, and the mean score.',
    'Loyalty: the % of ratings in the top two points of the loyalty scale.',
    'NPS: the % of promoters (9 or 10) minus the % of detractors (0 to 6), from -100 to +100.',
    `${holdText(model)} A group can also be held when it is the only other group that could be worked out from the total.`,
  ]) y = notes.paragraph(MARGIN, y, line, PAGE.w - 2 * MARGIN, { size: 13 }) + 12;
  pages.push(notes);
  return pages;
}

const utf16 = text => `<FEFF${Buffer.from(String(text), 'utf16le').swap16().toString('hex').toUpperCase()}>`;

// The whole .pdf file as bytes.
export function toPdf(model) {
  const pages = pagesOf(model);
  const objects = [];
  const add = body => objects.push(body);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(null);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  add(`<< /Title ${utf16(`${model.title} ${model.subtitle}`.trim())} /Producer (Indago portal) >>`);
  const kids = pages.map(page => {
    const stream = deflateSync(Buffer.from(page.ops.join('\n'), 'latin1'));
    const content = add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`), stream,
      Buffer.from('\nendstream')]));
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.w} ${PAGE.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> ` +
      `/Contents ${content} 0 R >>`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.map(id => `${id} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  const parts = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = parts[0].length;
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(offset);
    const part = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'),
      Buffer.from('\nendobj\n')]);
    parts.push(part);
    offset += part.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}` +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  parts.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(parts);
}
