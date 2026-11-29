// Alarms for the Orders page: which active orders need attention. Pure — dates are compared as YYYY-MM-DD strings.
export const PRE_SHIP = ['new', 'confirmed', 'deposit_paid', 'in_production', 'qc', 'packed'];
export const ON_THE_WAY = ['shipped', 'in_transit', 'customs'];
export const FLAGS = [
  { key: 'late', label: 'Late', tone: 'red', hint: 'Ship date or ETA has passed' },
  { key: 'ready', label: 'Ready to ship', tone: 'blue', hint: 'Packed, waiting to ship' },
  { key: 'arriving', label: 'Arriving soon', tone: 'amber', hint: 'ETA within 14 days' },
  { key: 'unpaid', label: 'Client unpaid', tone: 'amber', hint: 'The client still owes money on the order' },
  { key: 'po_wait', label: 'PO awaiting reply', tone: 'amber', hint: 'A purchase order was sent and the supplier has not answered' },
  { key: 'no_po', label: 'No supplier PO', tone: 'amber', hint: 'Confirmed order without a purchase order to the supplier' },
];
const plus = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
const day = v => (v ? String(v).slice(0, 10) : null);

/** order: { status, expected_ship_date, latest_eta, payment_status, amount_due }, pos: its supplier POs [{ status }]. Returns the flag keys that apply. */
export function orderFlags(order, pos = [], today = new Date().toISOString().slice(0, 10)) {
  const f = [], st = order.status, ship = day(order.expected_ship_date), eta = day(order.latest_eta);
  if (['delivered', 'closed', 'cancelled'].includes(st)) return f;
  // a booked shipment with a future ETA is not late, even when the planned ship date has passed
  if ((PRE_SHIP.includes(st) && ship && ship < today && !(eta && eta >= today)) || (ON_THE_WAY.includes(st) && eta && eta < today)) f.push('late');
  if (st === 'packed') f.push('ready');
  if (ON_THE_WAY.includes(st) && eta && eta >= today && eta <= plus(today, 14)) f.push('arriving');
  if (['unpaid', 'partial'].includes(order.payment_status) && Number(order.amount_due) > 0) f.push('unpaid');
  const live = pos.filter(p => !['cancelled', 'declined', 'draft'].includes(p.status));
  if (pos.some(p => p.status === 'sent')) f.push('po_wait');
  if (st !== 'new' && !live.length && !pos.some(p => p.status === 'draft')) f.push('no_po');
  return f;
}
