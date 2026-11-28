import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutSections, bankRows } from '../src/lib/doc-layout.js';
import { renderDocument } from '../src/lib/doc-pdf.js';

test('layoutSections: payment terms + schedule share one box next to the bank box', () => {
  const out = layoutSections([{ heading: 'Payment terms', text: '100% before shipment' }, { heading: 'Payment schedule', text: 'Total CNY 10.00' }, { heading: 'Bank details', text: 'Beneficiary: Lumi\nSWIFT Code: ABC' }, { heading: 'Notes', text: 'Hi' }, { heading: 'Empty', text: '  ' }]);
  assert.equal(out.length, 2);
  assert.equal(out[0].kind, 'row'); assert.equal(out[0].boxes.length, 2);
  assert.deepEqual([out[0].boxes[0].heading, out[0].boxes[0].lead, out[0].boxes[0].sub], ['Payment', '100% before shipment', 'Total CNY 10.00']);
  assert.deepEqual(out[0].boxes[1].rows, [{ k: 'Beneficiary', v: 'Lumi' }, { k: 'SWIFT Code', v: 'ABC' }]);
  assert.deepEqual(out[1], { kind: 'text', heading: 'Notes', text: 'Hi' });
});
test('bankRows: lines without a label stay as plain text', () => { assert.deepEqual(bankRows('Pay to our account\nIBAN: X1'), [{ k: '', v: 'Pay to our account' }, { k: 'IBAN', v: 'X1' }]); });
test('renderDocument: embeds the logo image and stays a valid PDF', () => {
  const buf = renderDocument({ title: 'T', no: 'N1', date: 'd', seller: { name: 'S', lines: [] }, partyLabel: 'Bill to', party: { name: 'P', lines: [] }, meta: [], currency: 'CNY', lines: [], sections: [{ heading: 'Payment terms', text: 'x' }] });
  const s = buf.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4') && s.includes('/Subtype /Image') && s.includes('/SMask') && s.trimEnd().endsWith('%%EOF'));
});
