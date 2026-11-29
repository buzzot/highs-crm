import test from 'node:test';
import assert from 'node:assert/strict';
import { orderFlags } from '../src/lib/order-flags.js';

const T = '2026-11-28';
test('orderFlags', () => {
  assert.deepEqual(orderFlags({ status: 'packed', expected_ship_date: '2026-11-20', latest_eta: '2026-12-15' }, [{ status: 'confirmed' }], T), ['ready']);   // shipment booked with a future ETA: not late
  assert.deepEqual(orderFlags({ status: 'confirmed', expected_ship_date: '2026-11-20' }, [{ status: 'confirmed' }], T), ['late']);
  assert.deepEqual(orderFlags({ status: 'packed', expected_ship_date: '2026-12-14' }, [{ status: 'confirmed' }], T), ['ready']);
  assert.deepEqual(orderFlags({ status: 'in_transit', latest_eta: '2026-12-05' }, [{ status: 'confirmed' }], T), ['arriving']);
  assert.deepEqual(orderFlags({ status: 'in_transit', latest_eta: '2026-11-27' }, [{ status: 'confirmed' }], T), ['late']);
  assert.deepEqual(orderFlags({ status: 'confirmed', payment_status: 'partial', amount_due: 100 }, [{ status: 'sent' }], T), ['unpaid', 'po_wait']);
  assert.deepEqual(orderFlags({ status: 'confirmed' }, [], T), ['no_po']);
  assert.deepEqual(orderFlags({ status: 'new' }, [], T), []);
  assert.deepEqual(orderFlags({ status: 'delivered', expected_ship_date: '2026-01-01' }, [], T), []);
});
