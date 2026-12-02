// Forwarders with their contact people (migration 0047). Everything is silent / empty before the migration is run.
import { admin } from './supabase.js';

/** Adds `people` (default first) to each forwarder. */
export async function withPeople(forwarders) {
  const list = forwarders || [];
  if (!list.length) return list;
  const { data, error } = await admin.from('forwarder_contacts').select('*').in('forwarder_id', list.map(f => f.id)).order('is_default', { ascending: false }).order('created_at');
  const by = {};
  if (!error) for (const p of data || []) (by[p.forwarder_id] ||= []).push(p);
  return list.map(f => ({ ...f, people: by[f.id] || [] }));
}

export async function allForwarders() {
  const { data } = await admin.from('forwarders').select('*').order('name');
  return withPeople(data || []);
}

/** The forwarders picked in a send form (forwarder_ids / person_ids), with their people. */
export async function pickedForwarders(body) {
  const fids = [].concat(body.forwarder_ids || []).filter(Boolean);
  const pids = [].concat(body.person_ids || []).filter(Boolean);
  let ids = [...fids];
  if (pids.length) { const { data } = await admin.from('forwarder_contacts').select('forwarder_id').in('id', pids); ids = [...ids, ...(data || []).map(x => x.forwarder_id)]; }
  ids = [...new Set(ids)];
  if (!ids.length) return [];
  const { data } = await admin.from('forwarders').select('*').in('id', ids);
  return withPeople(data || []);
}
