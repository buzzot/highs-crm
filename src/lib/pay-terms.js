// Payment wording that follows the payment plan, and a check that the two agree.
// Pure ES module: the proforma editor loads the same file in the browser (/js/pay-terms.js).

/** rows: [{label, percent}] with percent > 0, in order. */
export function termsFromPlan(rows) {
  const r = (rows || []).filter(x => Number(x.percent) > 0);
  if (!r.length) return '';
  const low = (t, d) => String(t || d).trim().toLowerCase();
  if (r.length === 1) return Number(r[0].percent) + '% ' + (Number(r[0].percent) === 100 ? 'before shipment' : low(r[0].label, 'payment'));
  return r.map((x, k) => Number(x.percent) + '% ' + (k === 0 ? low(x.label, 'deposit') + ' with the order' : low(x.label, 'balance') + (k === r.length - 1 ? ' before shipment' : ''))).join(', ');
}

/** Every percentage written in the wording, sorted: "30% deposit, 70% balance" → [30, 70]. */
export function percentsIn(text) {
  return [...String(text || '').matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].map(m => Number(m[1].replace(',', '.'))).sort((a, b) => a - b);
}

/** True when the wording names percentages that are not the plan's. Wording without any % is left alone. */
export function termsMismatch(text, rows) {
  const said = percentsIn(text);
  if (!said.length) return false;
  const plan = (rows || []).map(x => Number(x.percent)).filter(p => p > 0).sort((a, b) => a - b);
  return said.length !== plan.length || said.some((p, i) => Math.abs(p - plan[i]) > 0.001);
}
