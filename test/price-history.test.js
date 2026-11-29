import test from 'node:test';
import assert from 'node:assert/strict';
import { compareLine } from '../src/lib/price-compare.js';

test('compareLine: up, down, same, other currency, nothing before', () => {
  const prev = { unit_price: 100, currency: 'CNY' };
  assert.equal(compareLine({ unit_price: 104, currency: 'CNY' }, prev).kind, 'up');
  assert.equal(compareLine({ unit_price: 104, currency: 'CNY' }, prev).pct, 4);
  assert.equal(compareLine({ unit_price: 90, currency: 'CNY' }, prev).kind, 'down');
  assert.equal(compareLine({ unit_price: 100.001, currency: 'CNY' }, prev).kind, 'same');
  assert.equal(compareLine({ unit_price: 100, currency: 'USD' }, prev).kind, 'currency');
  assert.equal(compareLine({ unit_price: 100, currency: 'CNY' }, null), null);
});
