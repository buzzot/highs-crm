// Contact people of a client company (migration 0046). Everything is silent / empty before the migration is run.
import { admin } from './supabase.js';
export { contactBody } from './contact-form.js';

/** People of a company, default first. [] when there are none (or before the migration). */
export async function listContacts(orgId) {
  if (!orgId) return [];
  const { data, error } = await admin.from('org_contacts').select('*').eq('org_id', orgId).order('is_default', { ascending: false }).order('created_at');
  return error ? [] : data || [];
}

/** People with an email, shaped for the "send to" pickers: [{ email, label, is_default }]. */
export async function contactEmails(orgId) {
  return (await listContacts(orgId)).filter(p => p.email).map(p => ({ email: p.email, label: [p.name, p.title].filter(Boolean).join(' · '), is_default: !!p.is_default }));
}
