// Air cargo booking note (shipper's letter of instruction to the forwarder) as a US Letter PDF, filled from a shipment.
// No database here: bookingData() shapes the loaded records, bookingPdf() writes the file.
import { Pdf, LETTER, wrap, textWidth } from './pdf-write.js';
import { totals as packTotals } from './packing.js';

const s = v => (v == null ? '' : String(v).trim());
const lines = v => s(v).split('\n').map(x => x.trim()).filter(Boolean);
const num = (v, d = 2) => (v == null || v === '' || !Number.isFinite(Number(v)) ? '' : String(Math.round(Number(v) * 10 ** d) / 10 ** d));
// Incoterms where the shipper pays the main freight (prepaid); EXW / FCA / FOB leave it to the consignee (collect)
const PREPAID = ['CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'];
export const isPrepaid = incoterm => PREPAID.includes(s(incoterm).toUpperCase());

/** Shape the records of a shipment into the fields of the form. */
export function bookingData({ shipment: sh = {}, order = {}, org = {}, items = [], packing = [], forwarder = {}, company = {}, user = {}, today = new Date() }) {
  const people = (forwarder.people || []).filter(p => p.email);
  const person = people.find(p => p.is_default) || people[0] || null;
  const consignee = [s(org.name || order.client_name), ...lines(org.address), s([org.postal_code, org.city].filter(Boolean).join(' ')), s(org.country), s(org.delivery_address) ? `Deliver to: ${lines(org.delivery_address).join(', ')}` : '', [org.phone, org.email].filter(Boolean).join(' · ')].filter(Boolean);
  const shipper = [s(company.name), ...lines(company.address), [company.phone, company.email].filter(Boolean).join(' · ')].filter(Boolean);
  // goods: one line per distinct item ("Name — 1,200 pcs"); quantities of the same item on several packing lines are added up
  const byName = new Map();
  for (const x of (packing.length ? packing : items)) {
    const d = s(x.description || x.name); if (!d) continue;
    const q = x.quantity != null ? Number(x.quantity) * (packing.length ? Number(x.cartons || 1) : 1) : 0;
    byName.set(d, (byName.get(d) || 0) + (Number.isFinite(q) ? q : 0));
  }
  const goods = [...byName].map(([d, q]) => (q ? `${d} — ${q.toLocaleString('en-US')} pcs` : d));
  const pt = packing.length ? packTotals(packing) : null; // carton count, weight and volume from the packing list when there is one
  const info = (order.packing_info || {});
  return {
    forwarder: { name: s(forwarder.name), address: s(forwarder.office_address || forwarder.warehouse_address), phone: s(person?.phone), email: s(person?.email || forwarder.email) },
    shipper, consignee, notify: shipment_notify(consignee),
    flight: [s(sh.tracking_no), sh.etd ? `ETD ${s(sh.etd).slice(0, 10)}` : ''].filter(Boolean).join(' · '),
    from: s(sh.origin_port) || 'SZX', to: s(sh.destination_port),
    docs: 'Commercial invoice, Packing list',
    mawb: s(sh.bl_no), hawb: '',
    prepaid: isPrepaid(sh.incoterm), incoterm: s(sh.incoterm),
    handling: [s(sh.notes), s(info.remarks)].filter(Boolean).join('\n'),
    marks: s(info.marks) || s(order.order_no),
    pieces: pt?.cartons || sh.cartons || '', pcs: pt?.pieces || '', gross: pt?.gross || sh.gross_weight_kg || '', volume: pt?.cbm || sh.volume_cbm || '',
    goods,
    person: s(user.full_name), phone: s(user.phone || company.phone),
    date: new Date(today).toISOString().slice(0, 10), ref: s(order.order_no),
  };
}
/** Overlay what the person corrected in the review popup onto the loaded data (only fields that were posted). */
export function applyForm(d, b = {}) {
  const has = k => Object.prototype.hasOwnProperty.call(b, k);
  const one = v => s(v), many = v => lines(v);
  const o = { ...d, forwarder: { ...d.forwarder } };
  if (has('shipper')) o.shipper = many(b.shipper);
  if (has('consignee')) o.consignee = many(b.consignee);
  if (has('notify')) o.notify = many(b.notify);
  if (has('fw_phone')) o.forwarder.phone = one(b.fw_phone);
  if (has('fw_email')) o.forwarder.email = one(b.fw_email);
  for (const [k, f] of [['flight', 'flight'], ['from', 'from'], ['to', 'to'], ['mawb', 'mawb'], ['incoterm', 'incoterm'], ['person', 'person'], ['phone', 'phone'], ['marks', 'marks']]) if (has(k)) o[f] = one(b[k]);
  if (has('handling')) o.handling = s(b.handling);
  if (has('freight')) o.prepaid = b.freight !== 'cc';
  if (has('pieces')) o.pieces = one(b.pieces);
  if (has('gross')) o.gross = one(b.gross);
  if (has('volume')) o.volume = one(b.volume);
  if (has('goods')) o.goods = [].concat(b.goods).map(one).filter(Boolean);
  return o;
}
const shipment_notify = c => (c.length ? ['Same as consignee'] : []);

const INK = [10, 14, 20], MUTED = [70, 78, 90], EDGE = [60, 66, 76], SOFT = [236, 239, 243], BRAND = [18, 94, 82];
const TERMS_LIST = [
  '1. The shipper certifies that the particulars on the face hereof are correct and agrees to the conditions of carriage of the carrier.',
  '2. The shipper certifies that the shipment shown on this letter is not dangerous goods.',
  '3. In case of freight collect, if the consignee refuses to pay the freight, the shipper guarantees to pay the freight and related charges.',
  '4. No insurance will be effected except upon express instructions given in writing by the shipper.',
  '5. Cargo containing counterfeit-brand products, dangerous goods or prohibited items is refused. For any concealed or misdeclared cargo found by customs at the departure or destination airport, the forwarder reserves the right to pursue all related liability under law.',
];

/**
 * The PDF — the layout of the forwarder's original booking sheet (shipper / consignee / flight on the left, title and forwarder
 * on the right, cargo table, terms and signature at the bottom), drawn on one US Letter page. Cells are addressed like in the sheet: "A2:D2".
 */
export function bookingPdf(d) {
  const pdf = new Pdf({ size: LETTER });
  const M = 36, W = LETTER.w - 2 * M;
  // columns A–H (proportions of the original sheet) and rows 2–44 (points before scaling)
  const colW = [10.2, 12, 9.3, 6.3, 11.5, 12.2, 9, 22.2];
  const rowH = { 2: 18, 3: 18, 4: 12, 5: 12, 6: 12, 7: 12, 8: 12, 9: 16, 10: 18, 11: 16, 12: 16, 13: 14, 14: 14, 15: 14, 16: 14, 17: 16, 18: 20, 19: 18, 20: 22, 21: 30, 22: 18, 23: 12, 24: 14, 25: 16, 26: 34, 27: 20,
    28: 18, 29: 18, 30: 18, 31: 18, 32: 38, 33: 12, 34: 12, 35: 20, 36: 8, 37: 14, 38: 18, 39: 14, 40: 18, 41: 14, 42: 16, 43: 14, 44: 18 };
  const cw = colW.reduce((a, b) => a + b, 0), colX = [M]; colW.forEach(w => colX.push(colX[colX.length - 1] + w / cw * W));
  const total = Object.values(rowH).reduce((a, b) => a + b, 0), k = Math.min(1, (LETTER.h - 2 * M - 8) / total);
  const rowY = { 2: M }; for (let r = 2; r <= 44; r++) rowY[r + 1] = rowY[r] + rowH[r] * k;
  const rect = range => {
    const [a, b = a] = range.split(':'); const c1 = a.charCodeAt(0) - 65, r1 = Number(a.slice(1)), c2 = b.charCodeAt(0) - 65, r2 = Number(b.slice(1));
    return { x: colX[c1], y: rowY[r1], w: colX[c2 + 1] - colX[c1], h: rowY[r2 + 1] - rowY[r1] };
  };
  const flow = (arr, x, y, w, maxY, { size = 9.5, bold = false, color = INK, lead = 1.32, align = 'left', oneLine = false } = {}) => {
    const cut = (str) => { // too long for one line: shorten the name, keep the quantity after " — "
      const i = String(str).lastIndexOf(' — '), tail = i > 0 ? String(str).slice(i) : ''; let s2 = i > 0 ? String(str).slice(0, i) : String(str);
      if (textWidth(s2 + tail, size, bold) <= w) return s2 + tail;
      while (s2.length > 1 && textWidth(s2 + '…' + tail, size, bold) > w) s2 = s2.slice(0, -1); return s2.trimEnd() + '…' + tail; };
    const out = oneLine ? arr.map(cut) : arr.flatMap(t => wrap(String(t), w, size, bold));
    for (let i = 0; i < out.length; i++) {
      if (y + size * 0.85 > maxY) { if (i > 0) pdf.text('…', x, y - size * lead, { size, color: MUTED }); break; }
      pdf.text(out[i], align === 'center' ? x + w / 2 : x, y, { size, bold, color, align }); y += size * lead;
    }
  };
  // label cell: a small caption; value cell: text; both bordered like the sheet
  const label = (range, text, fill = null) => { const r = rect(range); pdf.rect(r.x, r.y, r.w, r.h, { stroke: EDGE, width: 0.6, fill }); pdf.text(text, r.x + 6, r.y + 5, { size: 7.6, bold: true, color: INK }); };
  const value = (range, arr, opt = {}) => {
    const r = rect(range); pdf.rect(r.x, r.y, r.w, r.h, { stroke: EDGE, width: 0.6 });
    const lines = (Array.isArray(arr) ? arr : [arr]).filter(x => x !== '' && x != null);
    if (opt.middle) { const n = lines.flatMap(t => wrap(String(t), r.w - 14, opt.size || 9, opt.bold)).length; flow(lines, r.x + 7, r.y + Math.max(5, (r.h - n * (opt.size || 9) * 1.32) / 2 + 1), r.w - 14, r.y + r.h - 2, opt); }
    else flow(lines, r.x + 7, r.y + 7, r.w - 14, r.y + r.h - 3, opt);
  };
  const tick = (range, on) => {
    const r = rect(range), bx = r.x + r.w / 2 - 6, by = r.y + r.h / 2 - 6;
    pdf.rect(r.x, r.y, r.w, r.h, { stroke: EDGE, width: 0.6 }); pdf.rect(bx, by, 12, 12, { stroke: INK, width: 0.9 });
    if (on) { pdf.line(bx + 2.5, by + 6.5, bx + 5, by + 9.5, { width: 1.5, color: INK }); pdf.line(bx + 5, by + 9.5, bx + 10, by + 2.5, { width: 1.5, color: INK }); }
  };

  // left: shipper, consignee
  label('A2:D2', "Shipper's name and address"); value('A3:D9', d.shipper);
  label('A10:D10', "Consignee's name and address"); value('A11:D16', d.consignee);
  // right: title and forwarder
  value('E2:H3', ['Air Cargo Booking Note'], { size: 16, bold: true, align: 'center', middle: true });
  value('E4:H8', [d.forwarder.name], { size: 12, bold: true, align: 'center', middle: true });
  value('E9:H9', [d.forwarder.address], { size: 9, color: MUTED, align: 'center', middle: true });
  value('E10:H10', [d.forwarder.phone && `Tel ${d.forwarder.phone}`], { size: 9, color: INK, align: 'center', middle: true });
  value('E11:H11', [d.forwarder.email && `Email: ${d.forwarder.email}`], { size: 9, color: INK, align: 'center', middle: true });
  label('E12:H12', 'Also notify party'); value('E13:H16', d.notify);
  // flight, airports
  label('A17:B18', 'Flight / date'); value('C17:D18', [d.flight || '—'], { size: 9.5 });
  value('E17:H18', [[d.ref && `Ref ${d.ref}`, d.date].filter(Boolean).join('  ·  ')], { size: 9, color: MUTED, middle: true, align: 'center' });
  label('A19:B19', 'Departure airport'); label('C19:D19', 'Destination airport'); label('E19:H19', 'Documents attached');
  value('A20:B20', [d.from], { size: 10, bold: true, middle: true }); value('C20:D20', [d.to], { size: 10, bold: true, middle: true }); value('E20:H20', [d.docs], { size: 9, middle: true });
  value('A21:D21', [d.incoterm && `Incoterm: ${d.incoterm}`], { size: 9.5, middle: true });
  label('E21:F21', 'MAWB No.'); label('G21:H21', 'HAWB No.');
  label('A22:A23', 'Prepaid PP'); tick('B22:B23', d.prepaid); label('C22:C23', 'Collect CC'); tick('D22:D23', !d.prepaid);
  value('A24:D24', ['']);
  value('E22:F24', [d.mawb], { size: 10, bold: true, align: 'center', middle: true }); value('G22:H24', [d.hawb], { size: 10, bold: true, align: 'center', middle: true });
  // handling
  label('A25:H25', 'Handling information and others'); value('A26:H26', d.handling ? d.handling.split('\n') : []);
  // cargo table
  label('A27:B27', 'Marks and numbers', SOFT); label('C27:C27', 'Pieces', SOFT); label('D27:E27', 'Gross weight', SOFT); label('F27:H27', 'Description of goods', SOFT);
  value('A28:B32', d.marks ? d.marks.split('\n') : []);
  value('C28:C32', [d.pieces === '' ? '' : String(d.pieces), d.pieces === '' ? '' : 'ctns'], { size: 11, bold: true, align: 'center' });
  value('D28:E32', [d.gross === '' ? '' : `${num(d.gross)} kg`, d.volume === '' ? '' : `${num(d.volume, 3)} cbm`], { size: 11, bold: true, align: 'center' });
  value('F28:H35', d.goods, { size: 9, oneLine: true });
  value('A33:E35', ['']);
  // terms and signature
  value('A36:E44', TERMS_LIST, { size: 6.8, color: [40, 46, 56], lead: 1.3 });
  value('F36:H36', ['']);
  label('F37:H37', 'Person in charge'); value('F38:H38', [d.person], { bold: true, size: 9.5, middle: true });
  label('F39:H39', 'Phone'); value('F40:H40', [d.phone], { size: 9.5, middle: true });
  label('F41:H42', 'Signature of shipper');
  label('F43:H43', 'Date'); value('F44:H44', [d.date], { size: 9.5, middle: true });
  return pdf.toBuffer({ title: `Air cargo booking note${d.ref ? ' ' + d.ref : ''}` });
}
