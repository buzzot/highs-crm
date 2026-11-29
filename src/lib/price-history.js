// Price history of products: every supplier PI line with a product is remembered (price, quantity, date, PO / order),
// and a new PI is compared with the product's price on the previous order.
import { admin } from './supabase.js';

import { compareLine, num } from './price-compare.js';

const missing = e => /product_price_history/.test(e?.message || '');

/** Remember the product lines of a PI (replaces what this PI stored before). Silent before migration 0045. */
export async function recordPrices(po, pi) {
  if (!pi?.id) return;
  const on = /^\d{4}-\d{2}-\d{2}$/.test(pi.pi_date || '') ? pi.pi_date : new Date().toISOString().slice(0, 10);
  const rows = (pi.lines || []).map((l, i) => ({ l, i })).filter(x => x.l.product_id && num(x.l.unit_price) != null).map(({ l, i }) => ({
    product_id: l.product_id, pi_id: pi.id, po_id: po.id, order_id: po.order_id || null, supplier_id: po.supplier_id || null, line_no: i,
    unit_price: num(l.unit_price), quantity: num(l.quantity) || 0, currency: pi.currency, recorded_on: on }));
  try {
    const del = await admin.from('product_price_history').delete().eq('pi_id', pi.id);
    if (del.error) { if (missing(del.error)) return; throw del.error; }
    if (rows.length) await admin.from('product_price_history').insert(rows);
  } catch (e) { if (!missing(e)) console.error('price history:', e.message); }
}

/** Per line of a PI: how its price compares with the same product on the previous order. Returns an array aligned to pi.lines. */
export async function priceChanges(po, pi) {
  const lines = pi?.lines || [], ids = [...new Set(lines.map(l => l.product_id).filter(Boolean))];
  if (!ids.length) return lines.map(() => null);
  const { data, error } = await admin.from('product_price_history').select('product_id, unit_price, quantity, currency, recorded_on, po_id, created_at')
    .in('product_id', ids).neq('po_id', po.id).order('recorded_on', { ascending: false }).order('created_at', { ascending: false }).limit(2000);
  if (error || !data?.length) return lines.map(() => null);
  const last = new Map();
  for (const h of data) if (!last.has(h.product_id)) last.set(h.product_id, h);
  const poIds = [...new Set([...last.values()].map(h => h.po_id).filter(Boolean))];
  const refs = new Map(poIds.length ? ((await admin.from('supplier_pos').select('id, ref').in('id', poIds)).data || []).map(x => [x.id, x.ref]) : []);
  return lines.map(l => {
    const prev = l.product_id ? last.get(l.product_id) : null;
    const c = compareLine({ unit_price: l.unit_price, currency: pi.currency }, prev);
    return c ? { ...c, prev: { ...prev, ref: refs.get(prev.po_id) || null } } : null;
  });
}

/** History of one product, newest first — one row per PO (its latest PI). */
export async function productHistory(productId) {
  const { data, error } = await admin.from('product_price_history').select('*, supplier_pos(ref), suppliers(name), orders(order_no)').eq('product_id', productId)
    .order('recorded_on', { ascending: false }).order('created_at', { ascending: false }).limit(200);
  if (error) return [];
  const seen = new Set();
  return (data || []).filter(h => { const k = h.po_id || h.id; if (seen.has(k)) return false; seen.add(k); return true; });
}
