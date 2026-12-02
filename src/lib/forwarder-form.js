// Forwarder (3PL) forms and the "who gets the email" rules — pure, no database (so tests can import it).
const s = (v, n) => String(v ?? '').trim().slice(0, n);
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const PERSON_ROLES = ['sales', 'operations', 'documents', 'finance', 'other'];

/** One contact person of a forwarder. */
export function personBody(b) {
  const role = s(b.role, 20).toLowerCase();
  const v = { name: s(b.name, 120), title: s(b.title, 120), role: PERSON_ROLES.includes(role) ? role : null, email: s(b.email, 200).toLowerCase(), phone: s(b.phone, 60), wechat: s(b.wechat, 80) };
  let error = null;
  if (!v.name) error = 'Enter the name.';
  else if (v.email && !EMAIL.test(v.email)) error = 'That email address does not look right.';
  return { values: v, error };
}

/** Company fields of a forwarder. */
export function companyBody(b, modes) {
  const v = { name: s(b.name, 160), warehouse_address: s(b.warehouse_address, 600), receiving_hours: s(b.receiving_hours, 200), office_address: s(b.office_address, 400), website: s(b.website, 200), routes: s(b.routes, 600), notes: s(b.notes, 2000) };
  const out = {}; for (const k of Object.keys(v)) out[k] = v[k] || null;
  out.name = v.name;
  out.modes = [].concat(b.modes || []).filter(m => modes.includes(m));
  return { values: out, error: v.name ? null : 'Enter the forwarder name.' };
}

/**
 * Who an email goes to. forwarders carry `people` ([{ id, name, email, is_default }]).
 *  - forwarder_ids: the forwarder's default person (or first with an email); a forwarder without people uses its old single email
 *  - person_ids: those specific people
 * Same email address is never used twice. → [{ fw, email, person }]
 */
export function pickTargets(forwarders, body) {
  const fids = new Set([].concat(body.forwarder_ids || []).filter(Boolean).map(String));
  const pids = new Set([].concat(body.person_ids || []).filter(Boolean).map(String));
  const out = [], seen = new Set();
  const add = (fw, email, person) => { const e = String(email || '').trim().toLowerCase(); if (!e || seen.has(e)) return; seen.add(e); out.push({ fw, email: e, person: person || null }); };
  for (const f of forwarders || []) {
    const ppl = (f.people || []).filter(p => p.email);
    for (const p of ppl) if (pids.has(String(p.id))) add(f, p.email, p);
    if (fids.has(String(f.id))) {
      const pick = ppl.find(p => p.is_default) || ppl[0];
      if (pick) add(f, pick.email, pick); else add(f, f.email, null);
    }
  }
  return out;
}
