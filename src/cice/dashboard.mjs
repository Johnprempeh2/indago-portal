// What the dashboard screens show for each score the server sends (GET /surveys/:id/dashboard, contract "API shape"
// on GRE-7883). The server works out every score and applies the 30-rating hold; a held score never reaches the
// browser, so these helpers only format what came back. Shared by the staff and client dashboards.

export const MEASURES = [
  { id: 'csat', label: 'Satisfaction', short: 'CSAT', how: 'Share in the top two points of the scale' },
  { id: 'nps', label: 'Net Promoter Score', short: 'NPS', how: 'Promoters (9 or 10) minus detractors (0 to 6)' },
  { id: 'loyalty', label: 'Loyalty', short: 'Loyalty', how: 'Share in the top two points of the scale' },
];

const count = n => (n ?? 0).toLocaleString('en-GB');

// The measures this survey has, in the order above.
export const measuresOf = data => MEASURES.filter(measure => data?.measures?.[measure.id]);

// One score, ready to show: { held, text, detail, n, bar } or null when the survey has no such measure.
// `bar` is { from, to } in percent of the track; NPS runs from -100 to +100 around a middle line.
export function scoreView(id, score, minBase = 30) {
  if (!score) return null;
  if (score.held) {
    return { held: true, n: score.n, text: 'Held', detail: `${count(score.n)} of ${minBase} ratings needed`, bar: null };
  }
  if (id === 'nps') {
    const text = score.score > 0 ? `+${score.score}` : String(score.score);
    const mid = 50;
    const end = mid + score.score / 2;
    return { held: false, n: score.n, text, detail: `${score.promoters}% promoters, ${score.passives}% passives, ${score.detractors}% detractors`,
      bar: { from: Math.min(mid, end), to: Math.max(mid, end) }, split: [score.detractors, score.passives, score.promoters] };
  }
  const detail = id === 'csat' && typeof score.mean === 'number' ? `Top two ${score.topTwo}%, mean ${score.mean.toFixed(2)}` : `Top two ${score.topTwo}%`;
  return { held: false, n: score.n, text: `${score.topTwo}%`, detail, bar: { from: 0, to: score.topTwo } };
}

// "interviews" or, when the scores are asked once per loop pass, "ratings".
export const unitText = (data, n) => {
  const word = data?.unit === 'iteration' ? 'rating' : 'interview';
  return `${count(n)} ${n === 1 ? word : `${word}s`}`;
};

// Launched surveys only: a draft has no dashboard (the server answers 400).
export const launchedSurveys = surveys => (surveys || []).filter(survey => survey.currentVersion || survey.version);

// The cut to ask for first: the one in the address, else the survey's first cut, else none (whole survey).
export function firstCut(cuts, wanted) {
  if (wanted !== undefined && (wanted === '' || cuts.some(cut => cut.id === wanted))) return wanted;
  return cuts[0]?.id ?? '';
}

// Held groups in a cut, for the sentence under the table.
export const heldCount = data => (data?.cells || []).filter(cell => cell.held).length;
