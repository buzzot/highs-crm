// Importing a freight quote from a screenshot / PDF / pasted text: pure helpers (no database), so tests can use them.
const s = v => String(v ?? '').trim();
const norm = v => s(v).toLowerCase().replace(/\b(co|ltd|limited|inc|llc|logistics|international|freight|forwarding|shipping|global|group|company)\b\.?/g, ' ').replace(/[^a-z0-9一-鿿]+/g, '');
const num = v => { const n = Number(String(v ?? '').replace(/[, ]/g, '')); return s(v) !== '' && Number.isFinite(n) ? n : null; };
const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(s(v)) ? s(v) : null);
const uuid = v => (/^[0-9a-f-]{36}$/i.test(s(v)) ? s(v) : null);
export const QUOTE_MODES = ['Sea FCL', 'Sea LCL', 'Air', 'Express', 'Rail', 'Truck'];

/** The forwarder in our list that the quote's company name most likely means. */
export function matchForwarder(name, forwarders = []) {
  const n = norm(name); if (!n) return null;
  return forwarders.find(f => norm(f.name) === n) || forwarders.find(f => { const m = norm(f.name); return m && (m.includes(n) || n.includes(m)); }) || null;
}

/** What the AI read → the editable form fields (so the person only checks and corrects). */
export function fromExtracted(x = {}, forwarders = []) {
  const fw = matchForwarder(x.company, forwarders);
  const mode = QUOTE_MODES.find(m => m.toLowerCase() === s(x.mode).toLowerCase()) || s(x.mode);
  return {
    is_quote: x.is_quote !== false, forwarder_id: fw?.id || '', forwarder_name: fw ? '' : s(x.company),
    amount: x.amount ?? '', currency: s(x.currency).toUpperCase().slice(0, 3) || 'USD', mode,
    origin: s(x.origin || x.loading_port), destination: s(x.destination), transit_days: x.transit_days ?? '',
    valid_until: day(x.valid_until) || '', etd: day(x.etd) || '', notes: s(x.summary),
  };
}

/** Clean a submitted form into a row. */
export function importFields(b = {}) {
  const cur = s(b.currency).toUpperCase();
  return {
    forwarder_id: uuid(b.forwarder_id), forwarder_name: s(b.forwarder_name).slice(0, 200) || null,
    amount: num(b.amount), currency: /^[A-Z]{3}$/.test(cur) ? cur : 'USD', mode: s(b.mode).slice(0, 40) || null,
    origin: s(b.origin).slice(0, 200) || null, destination: s(b.destination).slice(0, 200) || null,
    transit_days: num(b.transit_days) != null ? Math.round(num(b.transit_days)) : null, valid_until: day(b.valid_until), etd: day(b.etd),
    notes: s(b.notes).slice(0, 3000) || null, shipment_id: uuid(b.shipment_id),
  };
}
