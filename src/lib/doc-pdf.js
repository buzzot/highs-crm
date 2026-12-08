// PDF layout shared by the Purchase Order and the Proforma Invoice.
import { Pdf, A4, wrap, textWidth, loadPng } from './pdf-write.js';
import { roundCorners } from './png.js';
import { layoutSections } from './doc-layout.js';
import { followerFlags, cartonKey } from './packing.js';

let logoCache;
const logo = () => { try { return logoCache ||= roundCorners(loadPng(new URL('../../public/img/lumi-logo.png', import.meta.url)), 24); } catch { return null; } };

const INK = [27, 36, 48], MUTED = [102, 112, 128], LINE = [210, 215, 222], BRAND = [18, 94, 82], SOFT = [244, 246, 248];
const M = 42, W = A4.w - 2 * M, BOTTOM = A4.h - 60;

export const money = (v, cur) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return `${cur ? cur + ' ' : ''}${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const qtyFmt = v => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 3 }));
const priceFmt = v => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: Number(v) !== 0 && Math.abs(Number(v)) < 0.1 ? 4 : 2 }));

/**
 * @param {{ title: string, no: string, date: string, status?: string,
 *   seller: { name: string, lines: string[] }, partyLabel: string, party: { name: string, lines: string[] },
 *   meta: [string, string][], currency: string, lines: { description: string, sku?: string, quantity: number, unit?: string, unit_price: number }[],
 *   sections?: { heading: string, text: string }[], footer?: string }} d
 */
export function renderDocument(d) {
  const pdf = new Pdf();
  let y = M;
  const ensure = h => { if (y + h > BOTTOM) { pdf.addPage(); y = M; return true; } return false; };

  // header: logo + seller left, title right
  const lg = logo(), LG = 46, tx = lg ? M + LG + 12 : M;
  if (lg) pdf.image(lg, M, y, LG, LG);
  pdf.text(d.seller.name || 'Lumi Trade', tx, y + 1, { size: 15, bold: true, color: BRAND });
  let sy = y + 22;
  for (const l of d.seller.lines || []) { for (const w of wrap(l, 250, 9)) { pdf.text(w, tx, sy, { size: 8.5, color: MUTED }); sy += 11.5; } }
  pdf.text(d.title, M + W, y, { size: 17, bold: true, align: 'right', color: INK });
  pdf.text(d.no, M + W, y + 26, { size: 10, bold: true, align: 'right' });
  pdf.text(`Date: ${d.date}`, M + W, y + 41, { size: 8.5, color: MUTED, align: 'right' });
  if (d.status) pdf.text(d.status, M + W, y + 58, { size: 9, bold: true, color: BRAND, align: 'right' });
  y = Math.max(sy, y + (lg ? LG : 0), y + 62) + 6;
  pdf.line(M, y, M + W, y, { width: 1, color: BRAND }); y += 16;

  // party (left) and details (right): label and value sit close together
  const colW = (W - 28) / 2;
  const boxTop = y;
  pdf.text(d.partyLabel.toUpperCase(), M, y, { size: 7.5, bold: true, color: MUTED }); let py = y + 14;
  pdf.text(d.party.name || '—', M, py, { size: 10, bold: true }); py += 14;
  for (const l of d.party.lines || []) { for (const w of wrap(l, colW, 9)) { pdf.text(w, M, py, { size: 9 }); py += 12; } }
  const rx = M + colW + 28; let ry = y;
  const metaRows = (d.meta || []).filter(([, v]) => v != null && v !== '');
  const kw = Math.min(110, Math.max(48, ...metaRows.map(([k]) => textWidth(k, 9) + 14)));
  for (const [k, v] of metaRows) {
    const vl = wrap(String(v), colW - kw, 9, true);
    pdf.text(k, rx, ry, { size: 9, color: MUTED });
    vl.forEach((t, i) => pdf.text(t, rx + kw, ry + i * 12, { size: 9, bold: true }));
    ry += Math.max(1, vl.length) * 12 + 1;
  }
  y = Math.max(py, ry, boxTop + 40) + 12;

  // items table
  const cols = { n: M + 6, desc: M + 30, qty: M + W - 205, price: M + W - 120, amt: M + W - 8 };
  const descW = cols.qty - cols.desc - 38;
  const head = () => {
    pdf.rect(M, y, W, 22, { fill: SOFT });
    pdf.text('#', cols.n, y + 6, { size: 7.5, bold: true, color: MUTED });
    pdf.text('DESCRIPTION', cols.desc, y + 6, { size: 7.5, bold: true, color: MUTED });
    pdf.text('QTY', cols.qty + 30, y + 6, { size: 8.5, bold: true, color: MUTED, align: 'right' });
    pdf.text(`PRICE (${d.currency})`, cols.price + 52, y + 6, { size: 8.5, bold: true, color: MUTED, align: 'right' });
    pdf.text('AMOUNT', cols.amt, y + 6, { size: 8.5, bold: true, color: MUTED, align: 'right' });
    y += 28;
  };
  head();
  let total = 0;
  (d.lines || []).forEach((l, i) => {
    const amount = Number(l.quantity || 0) * Number(l.unit_price || 0);
    total += amount;
    const dl = wrap(l.description || '', descW, 9), sl = l.sku ? wrap(String(l.sku), descW, 8) : [];
    const h = (sl.length * 11 + dl.length * 12) + 11;
    if (ensure(h + 4)) { head(); }
    const yy = y, yb = y + sl.length * 11;
    sl.forEach((t, k) => pdf.text(t, cols.desc, yy + k * 11, { size: 8, color: MUTED }));
    pdf.text(String(i + 1), cols.n, yb, { size: 9, color: MUTED });
    dl.forEach((t, k) => pdf.text(t, cols.desc, yb + k * 12, { size: 9 }));
    pdf.text(`${qtyFmt(l.quantity)}${l.unit ? ' ' + l.unit : ''}`, cols.qty + 30, yb, { size: 9, align: 'right' });
    pdf.text(priceFmt(l.unit_price), cols.price + 52, yb, { size: 9, align: 'right' });
    pdf.text(money(amount), cols.amt, yb, { size: 9, bold: true, align: 'right' });
    y += h;
    pdf.line(M, y - 5, M + W, y - 5, { color: LINE });
  });
  ensure(40);
  y += 4;
  pdf.rect(M + W - 210, y, 210, 24, { fill: BRAND });
  pdf.text('TOTAL', M + W - 200, y + 7, { size: 9, bold: true, color: [255, 255, 255] });
  pdf.text(money(total, d.currency), M + W - 10, y + 7, { size: 10, bold: true, color: [255, 255, 255], align: 'right' });
  y += 44;

  // payment and text sections (plain, no boxes)
  for (const blk of layoutSections(d.sections)) {
    ensure(40);
    pdf.text(blk.heading.toUpperCase(), M, y, { size: 7.5, bold: true, color: MUTED }); y += 14;
    if (blk.kind === 'pay') {
      for (const t of blk.lead ? wrap(blk.lead, W, 10, true) : []) { ensure(14); pdf.text(t, M, y, { size: 10, bold: true }); y += 13; }
      for (const t of blk.sub ? wrap(blk.sub, W, 9) : []) { ensure(14); pdf.text(t, M, y, { size: 9, color: [60, 70, 84] }); y += 12; }
    } else {
      for (const t of wrap(blk.text, W, 9)) { ensure(14); pdf.text(t, M, y, { size: 9, color: [60, 70, 84] }); y += 12; }
    }
    y += 12;
  }

  // footer with page numbers on every page
  const n = pdf.pages.length;
  return finish(pdf, d, n);
}

function finish(pdf, d, n) {
  const all = pdf.pages;
  all.forEach((ops, i) => {
    pdf.pages = [ops];
    pdf.line(M, A4.h - 44, M + W, A4.h - 44, { color: LINE });
    pdf.text(d.footer || '', M, A4.h - 36, { size: 8, color: MUTED });
    pdf.text(`Page ${i + 1} of ${n}`, M + W, A4.h - 36, { size: 8, color: MUTED, align: 'right' });
  });
  pdf.pages = all;
  return pdf.toBuffer({ title: `${d.title} ${d.no}` });
}


// ---------------------------------------------------------------------------
// Packing list: A4 landscape, same look as the on-screen print view.
const n0 = v => (v == null || v === '' ? '' : Number(v).toLocaleString('en-US'));
const r2 = v => Math.round(Number(v) * 100) / 100;

/** @param {{ seller: { name: string }, orderNo: string, date: string, info?: object, rows: object[], t: object }} d */
export function renderPackingList(d) {
  const pdf = new Pdf({ landscape: true });
  const PM = 30, PW = pdf.w - 2 * PM, PBOTTOM = pdf.h - 46;
  const info = d.info || {};
  let y = PM;
  const ensure = h => { if (y + h > PBOTTOM) { pdf.addPage(); y = PM; return true; } return false; };

  pdf.text(d.seller?.name || 'Lumi Trade', PM, y, { size: 15, bold: true, color: BRAND });
  pdf.text('PACKING LIST', PM, y + 26, { size: 20, bold: true });
  // right: order, date, ship to, shipping way
  const meta = [['PL No.', info.pl_no], ['Order', d.orderNo], ['Date', d.date], ['Ship to', d.shipTo], ['Shipping way', info.mode]];
  const KX = PM + PW - 300, VX = PM + PW - 205;
  let my = y;
  for (const [k, v] of meta) {
    const vals = (Array.isArray(v) ? v : [v]).filter(Boolean).flatMap(x => wrap(String(x), 205, 9, false));
    if (!vals.length) continue;
    pdf.text(k, KX, my, { size: 9, color: MUTED });
    vals.forEach((l, i) => pdf.text(l, VX, my + i * 12, { size: 9, bold: i === 0 && (k === 'Ship to' || k === 'PL No.') }));
    my += vals.length * 12 + 2;
  }
  // left, under the title: shipper
  let ly = y + 56;
  const sh = (d.shipper || []).filter(Boolean).flatMap((x, i) => wrap(String(x), 330, 9, i === 0));
  if (sh.length) {
    pdf.text('Shipper', PM, ly, { size: 8, bold: true, color: MUTED }); ly += 12;
    sh.forEach((l, i) => { pdf.text(l, PM, ly, { size: 9, bold: i === 0 }); ly += 12; });
  }
  my = Math.max(my, ly - 2);
  y = Math.max(y + 56, my) + 8;
  pdf.line(PM, y, PM + PW, y, { width: 1.2, color: BRAND }); y += 14;

  // columns: [label, width, align]
  const spec = [['CTN NO.', 44, 'l'], ['CTNS', 32, 'r'], ['ITEM / SKU', 64, 'l'], ['DESCRIPTION', 0, 'l'], ['PCS/CTN', 42, 'r'], ['TOTAL PCS', 50, 'r'], ['L × W × H CM', 86, 'r'], ['CBM', 42, 'r'], ['GW/CTN', 44, 'r'], ['TOTAL GW', 52, 'r'], ['TOTAL NW', 52, 'r']];
  const GAP = 8;
  const fixed = spec.reduce((a, c) => a + c[1], 0) + GAP * (spec.length - 1);
  spec[3][1] = PW - fixed;
  let x0 = PM; const cols = spec.map(([label, w, al]) => { const c = { label, w, al, x: x0 }; x0 += w + GAP; return c; });
  const put = (str, c, yy, o = {}) => pdf.text(str, c.al === 'r' ? c.x + c.w : c.x, yy, { size: o.size || 8.5, bold: o.bold, color: o.color, align: c.al === 'r' ? 'right' : 'left' });
  let vTop = 0;
  const head = () => {
    vTop = y - 5;
    pdf.rect(PM - 4, y - 5, PW + 8, 20, { fill: SOFT });
    cols.forEach(c => put(c.label, c, y, { size: 7.5, bold: true, color: MUTED }));
    y += 22;
  };
  head();
  const dims = x => (x.length_cm ? `${Number(x.length_cm)} × ${Number(x.width_cm)} × ${Number(x.height_cm)}` : '—');
  const rows = d.rows || [], fol = followerFlags(rows);
  // a carton holding several items = one block: its carton no., count, size, volume and weights are one merged cell per column
  const groups = [];
  rows.forEach((x, i) => { const g = groups[groups.length - 1]; if (fol[i] && g && cartonKey(rows[g[0]].carton_no) === cartonKey(x.carton_no)) g.push(i); else groups.push([i]); });
  const MERGED = [0, 1, 6, 7, 8, 9, 10], half = GAP / 2;
  const vlines = bottom => cols.slice(1).forEach(c => pdf.line(c.x - half, vTop, c.x - half, bottom, { color: LINE }));
  for (const g of groups) {
    const lead = rows[g[0]];
    const hs = g.map(i => Math.max([...wrap(rows[i].description || '—', cols[3].w, 8.5), ...(rows[i].hs_code ? ['HS'] : [])].length, 1) * 11.5 + 7);
    const gh = hs.reduce((a, b) => a + b, 0);
    if (y + gh + 2 > PBOTTOM && gh < PBOTTOM - PM - 40) { vlines(y - 3); pdf.addPage(); y = PM; head(); }
    const gy = y, c = Number(lead.cartons || 1);
    g.forEach((i, k) => {
      const x = rows[i], desc = [...wrap(x.description || '—', cols[3].w, 8.5), ...(x.hs_code ? [`HS ${x.hs_code}`] : [])];
      if (y + hs[k] + 2 > PBOTTOM) { vlines(y - 3); pdf.addPage(); y = PM; head(); }
      desc.forEach((tx, j) => pdf.text(tx, cols[3].x, y + j * 11.5, { size: 8.5, color: x.hs_code && j === desc.length - 1 ? MUTED : INK }));
      put(x.sku || '', cols[2], y);
      put(n0(x.quantity), cols[4], y);
      put(x.quantity != null ? n0(x.quantity * c) : '', cols[5], y);
      y += hs[k];
      // between items of one carton the line stops at the merged columns; between cartons it runs across
      if (k < g.length - 1) pdf.line(cols[2].x - half, y - 3, cols[5].x + cols[5].w + half, y - 3, { color: LINE });
    });
    const vy = g.length > 1 ? gy + (gh - hs[0]) / 2 : gy; // merged values sit in the middle of the block
    put(String(lead.carton_no ?? ''), cols[0], vy);
    put(String(c), cols[1], vy);
    put(dims(lead), cols[6], vy);
    put(lead.cbm ? (Number(lead.cbm) * c).toFixed(3) : '', cols[7], vy);
    put(lead.gross_weight_kg != null ? String(Number(lead.gross_weight_kg)) : '', cols[8], vy);
    put(lead.gross_weight_kg != null ? n0(r2(lead.gross_weight_kg * c)) : '', cols[9], vy);
    put(lead.net_weight_kg != null ? n0(r2(lead.net_weight_kg * c)) : '', cols[10], vy);
    pdf.line(PM, y - 3, PM + PW, y - 3, { color: LINE });
  }
  vlines(y - 3);
  ensure(30);
  const t = d.t || {};
  pdf.rect(PM - 4, y - 1, PW + 8, 20, { fill: SOFT });
  put('TOTAL', cols[0], y + 4, { bold: true });
  put(String(t.cartons ?? ''), cols[1], y + 4, { bold: true });
  put(n0(t.pieces), cols[5], y + 4, { bold: true });
  put(t.cbm != null ? String(t.cbm) : '', cols[7], y + 4, { bold: true });
  put(`${n0(t.gross)} kg`, cols[9], y + 4, { bold: true });
  put(`${n0(t.net)} kg`, cols[10], y + 4, { bold: true });
  y += 34;

  const notes = [];
  if (info.marks) notes.push(['Shipping marks:', info.marks]);
  if (info.remarks) notes.push(['Notes:', info.remarks]);
  for (const [k, v] of notes) {
    for (const [i, l] of wrap(String(v), PW - 90, 9).entries()) { ensure(14); if (i === 0) pdf.text(k, PM, y, { size: 9, color: MUTED }); pdf.text(l, PM + 90, y, { size: 9 }); y += 12.5; }
  }
  ensure(14);
  pdf.text(`For forwarders: air chargeable ~ ${n0(t.chargeableAir)} kg (volumetric ${n0(t.volumetricAir)} kg at 1:6000) · sea LCL W/M ${t.wm ?? ''}${t.missing?.length ? ' · missing on some lines: ' + t.missing.join(', ') : ''}`, PM, y + 4, { size: 8, color: MUTED });

  const all = pdf.pages, n = all.length;
  all.forEach((ops, i) => {
    pdf.pages = [ops];
    pdf.line(PM, pdf.h - 34, PM + PW, pdf.h - 34, { color: LINE });
    pdf.text(`${d.no ? 'Packing list ' + d.no : 'Packing list'} · ${d.orderNo}`, PM, pdf.h - 28, { size: 8, color: MUTED });
    pdf.text(`Page ${i + 1} of ${n}`, PM + PW, pdf.h - 28, { size: 8, color: MUTED, align: 'right' });
  });
  pdf.pages = all;
  return pdf.toBuffer({ title: `Packing list ${d.no || d.orderNo}` });
}
