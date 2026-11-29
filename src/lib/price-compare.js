// Pure price comparison (no database), used by price-history.js
export const num = v => (Number.isFinite(Number(v)) ? Number(v) : null);

/** compare a PI line price with the previous one. null when there is nothing to compare. */
export function compareLine(cur, prev) {
  if (!prev) return null;
  const p = num(cur.unit_price), q = num(prev.unit_price);
  if (p == null || q == null) return null;
  if (cur.currency && prev.currency && cur.currency !== prev.currency) return { kind: 'currency', prev };
  const diff = Math.round((p - q) * 10000) / 10000;
  if (Math.abs(diff) < 0.005) return { kind: 'same', prev, diff: 0, pct: 0 };
  return { kind: diff > 0 ? 'up' : 'down', prev, diff, pct: q ? (diff / q) * 100 : null };
}
