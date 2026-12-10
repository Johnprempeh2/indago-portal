import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstCut, heldCount, partnerHeld, launchedSurveys, measuresOf, scoreView, unitText } from './dashboard.mjs';

test('a held score shows only its count, never a value or a bar', () => {
  assert.deepEqual(scoreView('csat', { n: 12, held: true }), { held: true, n: 12, text: 'Held', detail: '12 of 30 ratings needed', bar: null });
  assert.equal(scoreView('csat', null), null, 'a measure the survey does not have');
});

test('scores read as the server sent them', () => {
  const csat = scoreView('csat', { n: 118, held: false, topTwo: 64, mean: 3.9 });
  assert.equal(csat.text, '64%');
  assert.equal(csat.detail, 'Top two 64%, mean 3.90');
  assert.deepEqual(csat.bar, { from: 0, to: 64 });
  assert.equal(scoreView('loyalty', { n: 40, held: false, topTwo: 51 }).detail, 'Top two 51%');
  const nps = scoreView('nps', { n: 71, held: false, score: -29, promoters: 20, passives: 31, detractors: 49 });
  assert.equal(nps.text, '-29');
  assert.deepEqual(nps.bar, { from: 35.5, to: 50 }, 'a negative NPS runs left of the middle line');
  assert.equal(scoreView('nps', { n: 40, held: false, score: 12, promoters: 40, passives: 32, detractors: 28 }).text, '+12');
  assert.deepEqual(scoreView('nps', { n: 40, held: false, score: 12, promoters: 40, passives: 32, detractors: 28 }).bar, { from: 50, to: 56 });
});

test('measures, units, cuts and launched surveys', () => {
  assert.deepEqual(measuresOf({ measures: { csat: { question: 'q3' }, loyalty: null, nps: { question: 'q5' } } }).map(m => m.id), ['csat', 'nps']);
  assert.equal(unitText({ unit: 'interview' }, 1), '1 interview');
  assert.equal(unitText({ unit: 'iteration' }, 1200), '1,200 ratings');
  const cuts = [{ id: 'q1' }, { id: 'q9' }];
  assert.equal(firstCut(cuts), 'q1');
  assert.equal(firstCut(cuts, 'q9'), 'q9');
  assert.equal(firstCut(cuts, ''), '', 'whole survey only, when asked for');
  assert.equal(firstCut(cuts, 'gone'), 'q1');
  assert.equal(firstCut([], undefined), '');
  assert.equal(heldCount({ minBase: 30, cells: [{ held: true, base: 25 }, { held: false, base: 90 }, { held: true, base: 71 }] }), 1, 'a partner hold is not under 30');
  assert.equal(partnerHeld({ minBase: 30, cells: [{ held: true, base: 71, measures: { csat: { n: 71, held: true } } }] }), true);
  assert.equal(partnerHeld({ minBase: 30, cells: [{ held: true, base: 25, measures: { csat: { n: 25, held: true } } }] }), false);
  assert.deepEqual(launchedSurveys([{ id: 'a', currentVersion: null }, { id: 'b', currentVersion: 2 }]).map(s => s.id), ['b']);
});
