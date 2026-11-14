import test from 'node:test';
import assert from 'node:assert/strict';
import { termsFromPlan, percentsIn, termsMismatch } from '../src/lib/pay-terms.js';

const p3070 = [{ label: 'Deposit', percent: 30 }, { label: 'Balance', percent: 70 }];
test('termsFromPlan writes the usual wording', () => {
  assert.equal(termsFromPlan(p3070), '30% deposit with the order, 70% balance before shipment');
  assert.equal(termsFromPlan([{ label: 'Full payment before shipment', percent: 100 }]), '100% before shipment');
  assert.equal(termsFromPlan([{ label: '', percent: 0 }]), '');
});
test('percentsIn and termsMismatch', () => {
  assert.deepEqual(percentsIn('70% balance, 30% deposit'), [30, 70]);
  assert.equal(termsMismatch('30% deposit with the order, 70% balance before shipment', p3070), false);
  assert.equal(termsMismatch('30% deposit with the order, 70% balance before shipment', [{ label: 'Full', percent: 100 }]), true);
  assert.equal(termsMismatch('Net 30 days', [{ label: 'Full', percent: 100 }]), false);   // no % written → nothing to compare
  assert.equal(termsMismatch('', p3070), false);
});
test('what the editor writes always agrees with its plan', () => {
  for (const plan of [p3070, [{ label: 'Full', percent: 100 }], [{ label: 'Deposit', percent: 50 }, { label: 'Balance', percent: 50 }], [{ label: 'A', percent: 20 }, { label: 'B', percent: 30 }, { label: 'C', percent: 50 }]]) assert.equal(termsMismatch(termsFromPlan(plan), plan), false);
});

import { effectiveTerms } from '../src/lib/pay-terms.js';
test('effectiveTerms: stock wording follows the plan, hand-written wording stays', () => {
  const stock = '30% deposit with the order, 70% balance before shipment', one = [{ label: 'Full payment 10 days before arrival', percent: 100 }];
  assert.equal(effectiveTerms(stock, one, stock), '100% payment 10 days before arrival');
  assert.equal(effectiveTerms('', one, stock), '100% payment 10 days before arrival');
  assert.equal(effectiveTerms(stock, [{ label: 'Deposit', percent: 30 }, { label: 'Balance', percent: 70 }], stock), stock);
  assert.equal(effectiveTerms('Net 30, 40% advance', one, stock), 'Net 30, 40% advance');
  assert.equal(effectiveTerms(stock, [{ label: 'A', percent: 40 }], stock), stock);   // plan does not add up: leave it
});
