import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cartonCount, parseDims, normalizeRows, rowsFromSheet, totals, packingText, packingSheet } from '../src/lib/packing.js';
import { writeXlsx } from '../src/lib/xlsx-write.js';
import { readXlsx } from '../src/lib/xlsx-read.js';

test('carton ranges and dimensions', () => {
  assert.equal(cartonCount('1-20'), 20);
  assert.equal(cartonCount('21~25, 30'), 6);
  assert.equal(cartonCount('7'), 1);
  assert.deepEqual(parseDims('52*38*23CM'), [52, 38, 23]);
  assert.deepEqual(parseDims('60 × 40 × 35'), [60, 40, 35]);
});

test('rows are normalised and numbered; totals are per-carton × cartons', () => {
  const rows = normalizeRows([
    { description: 'LED lamp', cartons: 20, quantity: 20, dims: '52x38x23', gross_weight_kg: '14.0', net_weight_kg: 13 },
    { description: 'Charger', carton_no: '21-25', total_quantity: 500, length_cm: 40, width_cm: 30, height_cm: 30, total_gross_weight_kg: 60 },
    {},
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].carton_no, '1-20');
  assert.equal(rows[1].cartons, 5);
  assert.equal(rows[1].quantity, 100);
  assert.equal(rows[1].gross_weight_kg, 12);
  const t = totals(rows);
  assert.equal(t.cartons, 25);
  assert.equal(t.pieces, 900);
  assert.equal(t.gross, 340);
  assert.equal(t.cbm, Math.round((0.52 * 0.38 * 0.23 * 20 + 0.4 * 0.3 * 0.3 * 5) * 1000) / 1000);
  assert.deepEqual(t.missing, []);
});

test('spreadsheet layout is recognised by headers (English and Chinese)', () => {
  const sheet = [
    ['PACKING LIST'], [],
    ['CTN NO.', 'DESCRIPTION', 'QTY/CTN', 'CTNS', 'MEAS (CM)', 'G.W.(KGS)', 'N.W.(KGS)'],
    ['1-10', 'Bunny cloth book', 50, 10, '50*40*30', 8.5, 7.5],
    ['11-12', 'Giraffe fan', 24, 2, '45x35x40', 10, 9],
    ['TOTAL', '', '', 12],
  ];
  const rows = rowsFromSheet(sheet);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].length_cm, rows[0].width_cm, rows[0].height_cm], [50, 40, 30]);
  assert.equal(totals(rows).pieces, 548);
  const cn = rowsFromSheet([['箱号', '品名', '每箱', '箱数', '外箱尺寸', '毛重'], ['1-3', '宠物碗', 36, 3, '40x30x25', 9]]);
  assert.equal(cn.length, 1);
  assert.equal(cn[0].cartons, 3);
  assert.equal(rowsFromSheet([['a', 'b'], [1, 2]]), null);
});

test('text and Excel output round-trip', () => {
  const rows = normalizeRows([{ description: 'LED lamp', cartons: 2, quantity: 20, dims: '52x38x23', gross_weight_kg: 14 }]);
  const t = totals(rows);
  const order = { order_no: 'LT-2610-0001' };
  const txt = packingText({ order, info: { mode: 'Sea LCL', pol: 'Shenzhen', pod: 'Los Angeles' }, rows, t });
  assert.match(txt, /LT-2610-0001/); assert.match(txt, /2 ctns · 40 pcs/); assert.match(txt, /Shenzhen → To: Los Angeles|From: Shenzhen → To: Los Angeles/);
  const buf = writeXlsx(packingSheet({ order, rows, t }), { boldRows: [0, 6] });
  const wb = readXlsx(buf);
  const data = wb.sheets[0].rows;
  assert.equal(data[0][0], 'Lumi Trade — PACKING LIST');
  const head = data.findIndex(x => x && x[0] === 'CTN No.');
  assert.equal(data[head + 1][2], 'LED lamp');
  assert.equal(data[head + 2][0], 'TOTAL');
  assert.equal(data[head + 2][6], 40);
});

test('mixed cartons: rows sharing a CTN No. are one carton, counted once', async () => {
  const { normalizeRows, totals, followerFlags } = await import('../src/lib/packing.js');
  const rows = normalizeRows([
    { carton_no: '1', cartons: 1, description: 'S4M', quantity: 150, length_cm: 31, width_cm: 31, height_cm: 31, gross_weight_kg: 10 },
    { carton_no: '1', cartons: 1, description: 'S4F', quantity: 150, length_cm: 99, width_cm: 99, height_cm: 99, gross_weight_kg: 77 },
    { carton_no: '2', cartons: 1, description: 'S5M', quantity: 165, length_cm: 31, width_cm: 31, height_cm: 31, gross_weight_kg: 10 },
    { carton_no: ' 2 ', description: 'S5F', quantity: 35 },
  ]);
  assert.deepEqual(followerFlags(rows), [false, true, false, true]);
  assert.equal(rows[1].length_cm, null); assert.equal(rows[1].gross_weight_kg, null);
  const t = totals(rows);
  assert.equal(t.cartons, 2); assert.equal(t.pieces, 500); assert.equal(t.gross, 20); assert.equal(t.cbm, 0.06);
  assert.deepEqual(t.missing, []);
});

test('mixed cartons: a shared range keeps the leader count and does not renumber', async () => {
  const { normalizeRows, totals } = await import('../src/lib/packing.js');
  const rows = normalizeRows([{ carton_no: '1-10', description: 'A', quantity: 20 }, { carton_no: '1-10', description: 'B', quantity: 5 }, { description: 'C', quantity: 1 }]);
  assert.equal(rows[1].cartons, 10); assert.equal(rows[2].carton_no, '11');
  assert.equal(totals(rows).cartons, 11); assert.equal(totals(rows).pieces, 251);
});

test('forwarder emails: default person, chosen people, no duplicate addresses', async () => {
  const { pickTargets, personBody, companyBody } = await import('../src/lib/forwarder-form.js');
  const fw = [
    { id: 'f1', name: 'Jingyu', email: 'old@j.com', people: [{ id: 'p1', name: 'Anna', email: 'anna@j.com', is_default: true }, { id: 'p2', name: 'Chen', email: 'ops@j.com' }, { id: 'p3', name: 'NoMail', email: '' }] },
    { id: 'f2', name: 'HTL', email: 'htl@x.com', people: [] },
  ];
  assert.deepEqual(pickTargets(fw, { forwarder_ids: ['f1', 'f2'] }).map(t => t.email), ['anna@j.com', 'htl@x.com']);
  assert.deepEqual(pickTargets(fw, { person_ids: 'p2' }).map(t => t.email), ['ops@j.com']);
  assert.deepEqual(pickTargets(fw, { forwarder_ids: 'f1', person_ids: ['p1', 'p2'] }).map(t => t.email), ['anna@j.com', 'ops@j.com']);
  assert.equal(personBody({ name: '', email: '' }).error, 'Enter the name.');
  assert.match(personBody({ name: 'A', email: 'bad' }).error, /email/);
  assert.equal(personBody({ name: 'A', role: 'sales', email: 'A@X.com' }).values.email, 'a@x.com');
  const c = companyBody({ name: 'X', modes: ['air', 'bogus'], warehouse_address: ' ' }, ['air', 'rail']);
  assert.deepEqual(c.values.modes, ['air']); assert.equal(c.values.warehouse_address, null);
});

import { bookingData, bookingPdf } from '../src/lib/booking-form.js';
test('air booking form builds a PDF with prepaid logic', () => {
  const d = bookingData({ shipment: { incoterm: 'DAP', destination_port: 'RIX', cartons: 5, gross_weight_kg: 100, volume_cbm: 0.5 }, order: { order_no: 'O-1' }, org: { name: 'Client' }, company: { name: 'Lumi Trade' }, forwarder: { name: 'FW', people: [] }, user: { full_name: 'M' } });
  assert.equal(d.prepaid, true);
  const pdf = bookingPdf(d);
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
});

import { applyForm } from '../src/lib/booking-form.js';
test('booking form popup values override the loaded data', () => {
  const d = bookingData({ shipment: { incoterm: 'DAP' }, order: { order_no: 'O-1' }, forwarder: { name: 'FW', people: [] } });
  const o = applyForm(d, { mawb: ' 618-1234 ', freight: 'cc', goods: ['A — 5 pcs', '', 'B'], consignee: 'X\nY' });
  assert.equal(o.mawb, '618-1234'); assert.equal(o.prepaid, false); assert.deepEqual(o.goods, ['A — 5 pcs', 'B']); assert.deepEqual(o.consignee, ['X', 'Y']);
  assert.equal(o.ref, 'O-1'); // untouched fields stay
  assert.equal(bookingPdf(o).subarray(0, 4).toString(), '%PDF');
});

test('remembered addresses replace the defaults but keep the rest', () => {
  const d = bookingData({ shipment: { incoterm: 'DAP' }, order: { order_no: 'O-9' }, org: { name: 'Org' }, company: { name: 'Lumi' }, forwarder: { name: 'FW', people: [] } });
  const o = applyForm(d, { shipper: 'My Co\nShenzhen', consignee: 'IE Ivanov\nKazan', notify: 'Same as consignee' });
  assert.deepEqual(o.shipper, ['My Co', 'Shenzhen']); assert.deepEqual(o.consignee, ['IE Ivanov', 'Kazan']); assert.equal(o.ref, 'O-9');
});

import { renderPackingList } from '../src/lib/doc-pdf.js';
test('packing list PDF builds with a PL number', () => {
  const rows = normalizeRows([{ carton_no: '1', cartons: 1, description: 'X', sku: 'S', quantity: 5, length_cm: 10, width_cm: 10, height_cm: 10, gross_weight_kg: 1 }]);
  const buf = renderPackingList({ seller: { name: 'Lumi' }, no: 'N', orderNo: 'O-1', date: 'd', info: { pl_no: 'PL-2026-0001', mode: 'Air' }, rows, t: totals(rows), shipper: ['Lumi'], shipTo: ['Client'] });
  assert.equal(buf.subarray(0, 4).toString(), '%PDF');
});

import { matchForwarder, fromExtracted, importFields } from '../src/lib/quote-import.js';
test('quote import: forwarder match, AI fields, form cleaning', () => {
  const fws = [{ id: 'a1', name: 'Harvest Logistics Co., Ltd' }, { id: 'b2', name: 'Shenzhen Jingyu International' }];
  assert.equal(matchForwarder('HARVEST LOGISTICS', fws).id, 'a1');
  assert.equal(matchForwarder('Jingyu', fws).id, 'b2');
  assert.equal(matchForwarder('Unknown Cargo', fws), null);
  const f = fromExtracted({ company: 'Harvest Logistics', amount: 3250, currency: 'usd', mode: 'air', valid_until: '2026-12-20', summary: 'USD 3,250 Air' }, fws);
  assert.equal(f.forwarder_id, 'a1'); assert.equal(f.currency, 'USD'); assert.equal(f.mode, 'Air'); assert.equal(f.notes, 'USD 3,250 Air');
  const g = importFields({ forwarder_name: ' New FW ', amount: '1,250.50', currency: 'eur', transit_days: '5.4', etd: 'bad', shipment_id: 'nope' });
  assert.equal(g.amount, 1250.5); assert.equal(g.currency, 'EUR'); assert.equal(g.transit_days, 5); assert.equal(g.etd, null); assert.equal(g.shipment_id, null); assert.equal(g.forwarder_name, 'New FW');
});
