import { zip } from './zip.mjs';

// The wave report as a PowerPoint file (Office Open XML). Each chart is a native PowerPoint chart with its data in an
// embedded Excel sheet, so a researcher can restyle it or use "Edit Data" in PowerPoint. Our own writer: no new
// dependency. `model` comes from reportModel() in report.mjs.

const NS = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  c: 'http://schemas.openxmlformats.org/drawingml/2006/chart',
  s: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships',
  ct: 'http://schemas.openxmlformats.org/package/2006/content-types',
};
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PML = `xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"`;

export const COLOURS = { ink: '1F2933', muted: '5F6B7A', navy: '1F4E79', line: 'D5DCE4', tile: 'F1F5F9',
  csat: '1F4E79', loyalty: '2E86AB', nps: 'E07A00', promoters: '2E7D32', passives: '9AA5B1', detractors: 'C62828' };

// Slide 13.333 × 7.5 inches, in EMU (914,400 per inch).
const IN = 914_400;
const SLIDE = { cx: 12_192_000, cy: 6_858_000 };
const at = (x, y, w, h) => ({ x: Math.round(x * IN), y: Math.round(y * IN), w: Math.round(w * IN), h: Math.round(h * IN) });

// XML text: escaped, without the control characters XML 1.0 does not allow.
export const esc = value => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const rels = list => `${XML}<Relationships xmlns="${NS.rel}">${list.map(([id, type, target]) =>
  `<Relationship Id="${id}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${esc(target)}"/>`).join('')}</Relationships>`;

const xfrm = (box, tag = 'a:xfrm') => `<${tag}><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.w}" cy="${box.h}"/></${tag}>`;

const run = ({ text, size = 14, bold = false, colour = COLOURS.ink }) =>
  `<a:r><a:rPr lang="en-GB" sz="${size * 100}" b="${bold ? 1 : 0}" dirty="0"><a:solidFill><a:srgbClr val="${colour}"/></a:solidFill>` +
  `<a:latin typeface="Calibri"/><a:cs typeface="Calibri"/></a:rPr><a:t>${esc(text)}</a:t></a:r>`;
const para = ({ runs, align = 'l', space = 0 }) =>
  `<a:p><a:pPr algn="${align}"><a:spcAft><a:spcPts val="${space * 100}"/></a:spcAft></a:pPr>${runs.map(run).join('')}</a:p>`;

// A shape with text; `fill` gives it a background.
function shape(id, name, box, paragraphs, { fill = null, anchor = 't', inset = 0 } = {}) {
  const pad = Math.round(inset * IN);
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr${fill ? '' : ' txBox="1"'}/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `${fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : '<a:noFill/>'}<a:ln><a:noFill/></a:ln></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" lIns="${pad}" tIns="${pad}" rIns="${pad}" bIns="${pad}" anchor="${anchor}" rtlCol="0">` +
    `<a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraphs.length ? paragraphs.map(para).join('') : '<a:p/>'}</p:txBody></p:sp>`;
}

const chartFrame = (id, relId, box) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Chart ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
  `${xfrm(box, 'p:xfrm')}<a:graphic><a:graphicData uri="${NS.c}"><c:chart xmlns:c="${NS.c}" r:id="${relId}"/></a:graphicData>` +
  '</a:graphic></p:graphicFrame>';

const slideXml = shapes => `${XML}<p:sld ${PML}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/>` +
  '</p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm>' +
  `</p:grpSpPr>${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

// Spreadsheet column letters: 0 → A.
const column = index => (index >= 26 ? column(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + (index % 26));

// The chart's data as a small Excel workbook: categories down column A, one series per column from B.
function workbook(categories, series) {
  const cell = (ref, value) => value === null || value === undefined ? ''
    : typeof value === 'number' ? `<c r="${ref}"><v>${value}</v></c>`
      : `<c r="${ref}" t="inlineStr"><is><t>${esc(value)}</t></is></c>`;
  const rowsXml = [
    `<row r="1">${series.map((item, index) => cell(`${column(index + 1)}1`, item.name)).join('')}</row>`,
    ...categories.map((category, row) => `<row r="${row + 2}">${cell(`A${row + 2}`, category)}${series.map((item, index) =>
      cell(`${column(index + 1)}${row + 2}`, item.values[row])).join('')}</row>`),
  ];
  return zip([
    { name: '[Content_Types].xml', data: `${XML}<Types xmlns="${NS.ct}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'xl/workbook.xml']]) },
    { name: 'xl/workbook.xml', data: `${XML}<workbook xmlns="${NS.s}" xmlns:r="${NS.r}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: rels([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'styles', 'styles.xml']]) },
    { name: 'xl/worksheets/sheet1.xml', data: `${XML}<worksheet xmlns="${NS.s}"><sheetData>${rowsXml.join('')}</sheetData></worksheet>` },
    { name: 'xl/styles.xml', data: `${XML}<styleSheet xmlns="${NS.s}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>' },
  ]);
}

const noLine = '<a:ln><a:noFill/></a:ln>';
const textProps = (size, colour = COLOURS.ink) =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size * 100}"><a:solidFill><a:srgbClr val="${colour}"/></a:solidFill>` +
  '<a:latin typeface="Calibri"/></a:defRPr></a:pPr><a:endParaRPr lang="en-GB"/></a:p></c:txPr>';

// A bar chart. series: [{ name, colour, values, format }] with null for a held value (left as a gap).
// stacked: a 100% stacked bar of one row. Returns the chart XML.
function chartXml(categories, series, { dir = 'col', stacked = false, min = null, max = null } = {}) {
  const last = categories.length + 1;
  const sers = series.map((item, index) => {
    const ref = column(index + 1);
    const points = item.values.map((value, point) => value === null ? '' : `<c:pt idx="${point}"><c:v>${value}</c:v></c:pt>`).join('');
    return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>` +
      `<c:tx><c:strRef><c:f>Sheet1!$${ref}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(item.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>` +
      `<c:spPr><a:solidFill><a:srgbClr val="${item.colour}"/></a:solidFill>${noLine}</c:spPr><c:invertIfNegative val="0"/>` +
      `<c:dLbls><c:numFmt formatCode="${esc(item.format)}" sourceLinked="0"/><c:spPr><a:noFill/>${noLine}</c:spPr>` +
      `${textProps(11, stacked ? 'FFFFFF' : COLOURS.ink)}<c:dLblPos val="${stacked ? 'ctr' : 'outEnd'}"/><c:showLegendKey val="0"/>` +
      '<c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>' +
      `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$${last}</c:f><c:strCache><c:ptCount val="${categories.length}"/>` +
      `${categories.map((category, point) => `<c:pt idx="${point}"><c:v>${esc(category)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat>` +
      `<c:val><c:numRef><c:f>Sheet1!$${ref}$2:$${ref}$${last}</c:f><c:numCache><c:formatCode>General</c:formatCode>` +
      `<c:ptCount val="${categories.length}"/>${points}</c:numCache></c:numRef></c:val></c:ser>`;
  }).join('');
  const scaling = `<c:scaling><c:orientation val="${dir === 'bar' ? 'maxMin' : 'minMax'}"/>${max === null ? '' : `<c:max val="${max}"/>`}` +
    `${min === null ? '' : `<c:min val="${min}"/>`}</c:scaling>`;
  return `${XML}<c:chartSpace xmlns:c="${NS.c}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"><c:date1904 val="0"/><c:roundedCorners val="0"/>` +
    '<c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>' +
    `<c:barChart><c:barDir val="${dir}"/><c:grouping val="${stacked ? 'percentStacked' : 'clustered'}"/><c:varyColors val="0"/>${sers}` +
    `<c:gapWidth val="${stacked ? 40 : 80}"/>${stacked ? '<c:overlap val="100"/>' : ''}<c:axId val="1001"/><c:axId val="1002"/></c:barChart>` +
    `<c:catAx><c:axId val="1001"/>${scaling.replace(/<c:max[^>]*>|<c:min[^>]*>/g, '')}<c:delete val="${stacked ? 1 : 0}"/>` +
    `<c:axPos val="${dir === 'bar' ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/>` +
    `<c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr><a:ln><a:solidFill><a:srgbClr val="${COLOURS.line}"/></a:solidFill></a:ln></c:spPr>` +
    `${textProps(11)}<c:crossAx val="1002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/>` +
    '<c:noMultiLvlLbl val="0"/></c:catAx>' +
    `<c:valAx><c:axId val="1002"/>${dir === 'bar' ? scaling.replace('maxMin', 'minMax') : scaling}<c:delete val="${stacked ? 1 : 0}"/>` +
    `<c:axPos val="${dir === 'bar' ? 'b' : 'l'}"/><c:majorGridlines><c:spPr><a:ln><a:solidFill><a:srgbClr val="${COLOURS.line}"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>` +
    `<c:numFmt formatCode="${stacked ? '0%' : 'General'}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/>` +
    `<c:tickLblPos val="nextTo"/><c:spPr>${noLine}</c:spPr>${textProps(10, COLOURS.muted)}<c:crossAx val="1001"/><c:crosses val="autoZero"/>` +
    '<c:crossBetween val="between"/></c:valAx></c:plotArea>' +
    `<c:legend><c:legendPos val="${stacked ? 'b' : 't'}"/><c:overlay val="0"/>${textProps(11)}</c:legend>` +
    '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>' +
    `${textProps(11)}<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
}

const FORMATS = { csat: '0"%"', loyalty: '0"%"', nps: '+0;-0;0' };

const title = (id, text, sub) => [
  shape(id, 'Title', at(0.6, 0.4, 12.1, 0.7), [{ runs: [{ text, size: 28, bold: true, colour: COLOURS.navy }] }]),
  ...(sub ? [shape(id + 1, 'Subtitle', at(0.6, 1.05, 12.1, 0.45), [{ runs: [{ text: sub, size: 14, colour: COLOURS.muted }] }])] : []),
];
const footnote = (id, text) => shape(id, 'Note', at(0.6, 6.75, 12.1, 0.5), [{ runs: [{ text, size: 10, colour: COLOURS.muted }] }]);

export const formatValue = (measure, value) => value === null ? null
  : measure === 'nps' ? `${value > 0 ? '+' : ''}${value}` : `${value}%`;
export const baseText = model => `Base: ${model.base} ${model.unit === 'iteration' ? 'rated passes' : 'complete interviews'}`;
export const holdText = model => `Scores from fewer than ${model.minBase} ratings are held: only their count is shown.`;
export const rowLabel = row => `${row.label} (n=${row.base})${row.held ? ', held' : ''}`;

// Slides: [{ shapes, charts: [{ xml, data }] }]. A chart's relationship id is rId2 onwards (rId1 is the layout).
export function slidesOf(model) {
  const slides = [];
  slides.push({
    shapes: [
      shape(2, 'Band', at(0, 0, 13.333, 0.25), [], { fill: COLOURS.navy }),
      shape(3, 'Title', at(0.8, 2.2, 11.7, 1.2), [{ runs: [{ text: model.title, size: 40, bold: true, colour: COLOURS.navy }] }], { anchor: 'b' }),
      shape(4, 'Subtitle', at(0.8, 3.5, 11.7, 0.6), [{ runs: [{ text: model.subtitle, size: 20, colour: COLOURS.ink }] }]),
      shape(5, 'Details', at(0.8, 4.3, 11.7, 1.4), [
        { runs: [{ text: `Wave report, version ${model.version} · ${model.date}`, size: 14, colour: COLOURS.muted }], space: 4 },
        { runs: [{ text: baseText(model), size: 14, colour: COLOURS.muted }], space: 4 },
        { runs: [{ text: holdText(model), size: 14, colour: COLOURS.muted }] },
      ]),
    ],
    charts: [],
  });

  if (!model.measures.length) {
    slides.push({ shapes: [...title(2, 'Headline scores', baseText(model)), shape(4, 'Empty', at(0.6, 2, 12.1, 1), [{
      runs: [{ text: 'This survey has no CSAT, loyalty or NPS question, so the report has no scores.', size: 18 }] }])], charts: [] });
  } else {
    const width = 12.1 / model.headline.length;
    const tiles = model.headline.map((item, index) => shape(4 + index, `${item.name} score`, at(0.6 + index * width, 1.7, width - 0.2, 2.1), [
      { runs: [{ text: item.name, size: 16, bold: true, colour: COLOURS[item.key] }], space: 2 },
      { runs: [{ text: item.held ? 'Held' : item.text, size: 40, bold: true, colour: COLOURS.ink }], space: 2 },
      { runs: [{ text: item.held ? `Only ${item.n} ratings, fewer than ${model.minBase}` : `${item.detail} · n=${item.n}`, size: 12, colour: COLOURS.muted }] },
    ], { fill: COLOURS.tile, inset: 0.2 }));
    const charts = [];
    const shapes = [...title(2, 'Headline scores', baseText(model)), ...tiles];
    if (model.nps) {
      const series = [['Promoters (9-10)', 'promoters'], ['Passives (7-8)', 'passives'], ['Detractors (0-6)', 'detractors']]
        .map(([name, key]) => ({ name, colour: COLOURS[key], values: [model.nps[key] / 100], format: '0%' }));
      charts.push({ xml: chartXml(['NPS'], series, { dir: 'bar', stacked: true }), data: workbook(['NPS'], series) });
      shapes.push(shape(10, 'NPS heading', at(0.6, 4.2, 12.1, 0.4), [{ runs: [{ text: `How the NPS is made up (n=${model.nps.n})`, size: 14, bold: true }] }]));
      shapes.push(chartFrame(11, 'rId2', at(0.6, 4.6, 12.1, 1.9)));
    }
    shapes.push(footnote(12, holdText(model)));
    slides.push({ shapes, charts });

    for (const section of model.sections.filter(item => item.rows.length)) {
      const categories = section.rows.map(rowLabel);
      const series = model.measures.map(measure => ({ name: measure.axis, colour: COLOURS[measure.key], format: FORMATS[measure.key],
        values: section.rows.map(row => row.values[measure.key]) }));
      const negative = series.some(item => item.values.some(value => value !== null && value < 0));
      const held = section.rows.filter(row => row.held).map(row => row.label);
      const note = held.length ? `Held (fewer than ${model.minBase} ratings, or held so a held group cannot be worked out): ${held.join(', ')}.`
        : holdText(model);
      slides.push({
        shapes: [...title(2, section.label, `Scores by answer · ${baseText(model)}`), chartFrame(4, 'rId2', at(0.6, 1.6, 12.1, 5.0)), footnote(5, note)],
        charts: [{ xml: chartXml(categories, series, { min: negative ? -100 : 0, max: 100 }), data: workbook(categories, series) }],
      });
    }
  }

  slides.push({
    shapes: [...title(2, 'How to read this report'), shape(4, 'Notes', at(0.6, 1.6, 12.1, 5), [
      { runs: [{ text: 'CSAT: the % of ratings in the top two points of the satisfaction scale, and the mean score.', size: 16 }], space: 10 },
      { runs: [{ text: 'Loyalty: the % of ratings in the top two points of the loyalty scale.', size: 16 }], space: 10 },
      { runs: [{ text: 'NPS: the % of promoters (9 or 10) minus the % of detractors (0 to 6), from -100 to +100.', size: 16 }], space: 10 },
      { runs: [{ text: `${holdText(model)} A group can also be held when it is the only other group that could be worked out from the total.`, size: 16 }], space: 10 },
      { runs: [{ text: 'The charts are editable: in PowerPoint, right-click a chart and choose Edit Data.', size: 16 }] },
    ])],
    charts: [],
  });
  return slides;
}

const THEME = `${XML}<a:theme xmlns:a="${NS.a}" name="Indago"><a:themeElements><a:clrScheme name="Indago">` +
  '<a:dk1><a:srgbClr val="1F2933"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F4E79"/></a:dk2>' +
  '<a:lt2><a:srgbClr val="F1F5F9"/></a:lt2><a:accent1><a:srgbClr val="1F4E79"/></a:accent1><a:accent2><a:srgbClr val="2E86AB"/></a:accent2>' +
  '<a:accent3><a:srgbClr val="E07A00"/></a:accent3><a:accent4><a:srgbClr val="2E7D32"/></a:accent4><a:accent5><a:srgbClr val="9AA5B1"/></a:accent5>' +
  '<a:accent6><a:srgbClr val="C62828"/></a:accent6><a:hlink><a:srgbClr val="1F4E79"/></a:hlink><a:folHlink><a:srgbClr val="5F6B7A"/></a:folHlink>' +
  '</a:clrScheme><a:fontScheme name="Indago"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>' +
  '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>' +
  '<a:fmtScheme name="Indago"><a:fillStyleLst>' + '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3) + '</a:fillStyleLst>' +
  '<a:lnStyleLst>' + [6350, 12700, 19050].map(w => `<a:ln w="${w}"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>`).join('') +
  '</a:lnStyleLst><a:effectStyleLst>' + '<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3) + '</a:effectStyleLst>' +
  '<a:bgFillStyleLst>' + '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3) + '</a:bgFillStyleLst></a:fmtScheme>' +
  '</a:themeElements></a:theme>';

const EMPTY_TREE = '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm>' +
  '<a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>';

// The whole .pptx file as bytes.
export function toPptx(model) {
  const slides = slidesOf(model);
  const files = [];
  const overrides = [];
  const type = name => `application/vnd.openxmlformats-officedocument.${name}`;
  const add = (name, data, contentType) => {
    files.push({ name, data });
    if (contentType) overrides.push(`<Override PartName="/${name}" ContentType="${contentType}"/>`);
  };

  let chartNumber = 0;
  slides.forEach((slide, index) => {
    const number = index + 1;
    const slideRels = [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']];
    slide.charts.forEach((chart, chartIndex) => {
      chartNumber += 1;
      slideRels.push([`rId${chartIndex + 2}`, 'chart', `../charts/chart${chartNumber}.xml`]);
      add(`ppt/charts/chart${chartNumber}.xml`, chart.xml, type('drawingml.chart+xml'));
      add(`ppt/charts/_rels/chart${chartNumber}.xml.rels`, rels([['rId1', 'package', `../embeddings/Microsoft_Excel_Worksheet${chartNumber}.xlsx`]]));
      add(`ppt/embeddings/Microsoft_Excel_Worksheet${chartNumber}.xlsx`, chart.data);
    });
    add(`ppt/slides/slide${number}.xml`, slideXml(slide.shapes), type('presentationml.slide+xml'));
    add(`ppt/slides/_rels/slide${number}.xml.rels`, rels(slideRels));
  });

  add('ppt/presentation.xml', `${XML}<p:presentation ${PML} saveSubsetFonts="1">` +
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
    `<p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join('')}</p:sldIdLst>` +
    `<p:sldSz cx="${SLIDE.cx}" cy="${SLIDE.cy}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  type('presentationml.presentation.main+xml'));
  const tail = slides.length + 2;
  add('ppt/_rels/presentation.xml.rels', rels([
    ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'],
    ...slides.map((_, index) => [`rId${index + 2}`, 'slide', `slides/slide${index + 1}.xml`]),
    [`rId${tail}`, 'presProps', 'presProps.xml'], [`rId${tail + 1}`, 'viewProps', 'viewProps.xml'],
    [`rId${tail + 2}`, 'theme', 'theme/theme1.xml'], [`rId${tail + 3}`, 'tableStyles', 'tableStyles.xml'],
  ]));
  add('ppt/presProps.xml', `${XML}<p:presentationPr ${PML}/>`, type('presentationml.presProps+xml'));
  add('ppt/viewProps.xml', `${XML}<p:viewPr ${PML}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>` +
    '<p:gridSpacing cx="76200" cy="76200"/></p:viewPr>', type('presentationml.viewProps+xml'));
  add('ppt/tableStyles.xml', `${XML}<a:tblStyleLst xmlns:a="${NS.a}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`, type('presentationml.tableStyles+xml'));
  add('ppt/theme/theme1.xml', THEME, type('theme+xml'));
  add('ppt/slideMasters/slideMaster1.xml', `${XML}<p:sldMaster ${PML}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>` +
    `${EMPTY_TREE}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" ` +
    'accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>', type('presentationml.slideMaster+xml'));
  add('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]));
  add('ppt/slideLayouts/slideLayout1.xml', `${XML}<p:sldLayout ${PML} type="blank" preserve="1"><p:cSld name="Blank">${EMPTY_TREE}</p:cSld>` +
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>', type('presentationml.slideLayout+xml'));
  add('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]));
  add('docProps/core.xml', `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:title>${esc(`${model.title} ${model.subtitle}`.trim())}</dc:title><dc:creator>Indago portal</dc:creator></cp:coreProperties>`,
  'application/vnd.openxmlformats-package.core-properties+xml');
  add('docProps/app.xml', `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">` +
    `<Application>Indago portal</Application><Slides>${slides.length}</Slides></Properties>`, type('extended-properties+xml'));
  add('_rels/.rels', rels([
    ['rId1', 'officeDocument', 'ppt/presentation.xml'],
    ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'],
    ['rId3', 'extended-properties', 'docProps/app.xml'],
  ]));

  const contentTypes = `${XML}<Types xmlns="${NS.ct}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `<Default Extension="xlsx" ContentType="${type('spreadsheetml.sheet')}"/>${overrides.join('')}</Types>`;
  return zip([{ name: '[Content_Types].xml', data: contentTypes }, ...files]);
}
