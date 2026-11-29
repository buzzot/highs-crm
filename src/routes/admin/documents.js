import { Router } from '../../lib/router.js';
import multer from '../../lib/multer-utf8.js';
import { admin, rawDb } from '../../lib/supabase.js';
import { isManager, levelOf } from '../../lib/access.js';
import { uploadDocument, signedUrl, deleteDocument, downloadDocument } from '../../lib/storage.js';
import { sendEmail } from '../../lib/mailer.js';
import { documentsEmail } from '../../lib/email-templates.js';
import { getCompany } from '../../lib/purchase.js';
import { log } from '../../lib/activity.js';
import { bool, back, DOC_KINDS, NEVER_CLIENT_KINDS } from '../../lib/util.js';
import { localizeEmail } from '../../lib/i18n.js';
import { orderLang } from '../../lib/lang.js';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const ENTITIES = ['request', 'quote', 'order', 'shipment', 'product', 'supplier', 'freight_cost'];
const safeBack = u => (typeof u === 'string' && u.startsWith('/admin') ? u : '/admin');

// Generic upload used by the documents panel on every detail page
r.post('/upload', upload.array('files', 20), async (req, res) => {
  const { entity_type, entity_id, kind, title, client_visible, redirect } = req.body;
  const to = safeBack(redirect);
  if (!ENTITIES.includes(entity_type) || !entity_id) return back(res, to, { err: 'Invalid upload target.' });
  if (!req.files?.length) return back(res, to, { err: 'Choose at least one file.' });
  const k = DOC_KINDS.includes(kind) ? kind : 'other';
  const visible = NEVER_CLIENT_KINDS.includes(k) ? false : bool(client_visible);
  for (const file of req.files) {
    await uploadDocument({
      file, entityType: entity_type, entityId: entity_id, kind: k,
      title: req.files.length === 1 && title ? title : file.originalname,
      clientVisible: visible, uploadedBy: req.user.id,
    });
  }
  await log({
    entityType: entity_type, entityId: entity_id, action: 'documents_uploaded', actorId: req.user.id,
    clientVisible: visible && ['order', 'request'].includes(entity_type),
    detail: { kind: k, count: req.files.length, note: `${req.files.length} × ${k.replace(/_/g, ' ')}` },
  });
  back(res, to, { msg: `${req.files.length} file(s) uploaded.` });
});

// E-mail the selected documents (attached) to the client and/or any typed address; every send is recorded
const MAX_ATTACH = 20 * 1024 * 1024;
const list = v => (Array.isArray(v) ? v : v ? [v] : []);
r.post('/send', async (req, res) => {
  const { entity_type, entity_id, redirect, message } = req.body;
  const to = safeBack(redirect);
  const ids = list(req.body.ids).filter(x => /^[0-9a-f-]{36}$/i.test(x));
  if (!ids.length) return back(res, to, { err: 'Tick at least one document to send.' });
  const emails = [...new Set([...list(req.body.to_client), ...String(req.body.to_other || '').split(/[,;\s]+/)].map(x => x.trim().toLowerCase()).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))];
  if (!emails.length) return back(res, to, { err: 'Choose the client or type an email address to send to.' });
  const { data: docs } = await admin.from('documents').select('*').in('id', ids).eq('entity_type', entity_type).eq('entity_id', entity_id);
  if (!docs?.length) return back(res, to, { err: 'Those documents were not found.' });
  if (docs.some(d => d.kind === 'factory_invoice')) return back(res, to, { err: 'Factory invoices are internal and can never be sent to a client — untick them.' });
  let order = null;
  if (entity_type === 'shipment') {
    const { data: sh } = await admin.from('shipments').select('order_id').eq('id', entity_id).maybeSingle();
    if (sh) order = (await admin.from('orders').select('id, order_no').eq('id', sh.order_id).maybeSingle()).data;
  } else if (entity_type === 'order') order = (await admin.from('orders').select('id, order_no').eq('id', entity_id).maybeSingle()).data;
  if (!order) return back(res, to, { err: 'Documents can only be sent from an order or shipment.' });
  let total = 0; const attachments = [];
  try {
    for (const d of docs) {
      const content = await downloadDocument(d.storage_path);
      total += content.length;
      const ext = (d.storage_path.split('.').pop() || 'pdf').toLowerCase();
      const base = String(d.title || 'document').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\.[a-z0-9]{2,4}$/i, '').trim();
      attachments.push({ filename: `${base}.${ext}`, content });
    }
  } catch (e) { return back(res, to, { err: `Could not read a file: ${e.message}` }); }
  if (total > MAX_ATTACH) return back(res, to, { err: `The files add up to ${(total / 1048576).toFixed(1)} MB — send fewer at once (limit ${MAX_ATTACH / 1048576} MB).` });
  const company = await getCompany(admin);
  try { await sendEmail({ to: emails, ...localizeEmail(documentsEmail({ order, docs, company, message: String(message || '').trim().slice(0, 1500) }), await orderLang(order.id)), attachments }); }
  catch (e) { return back(res, to, { err: e.message }); }
  const { error: hErr } = await admin.from('document_sends').insert(docs.map(d => ({ document_id: d.id, sent_by: req.user.id, to_emails: emails, message: String(message || '').trim().slice(0, 1500) || null })));
  await log({ entityType: entity_type, entityId: entity_id, action: 'documents_sent', actorId: req.user.id, clientVisible: false, detail: { note: `${docs.length} document(s) → ${emails.join(', ')}` } });
  back(res, to, hErr
    ? { msg: `Sent to ${emails.join(', ')}.`, err: /document_sends/.test(hErr.message) ? 'The history could not be saved — run supabase/migrations/0026_document_sends.sql first.' : hErr.message }
    : { msg: `${docs.length} document${docs.length === 1 ? '' : 's'} sent to ${emails.join(', ')}.` });
});

// a document's file never changes, so its path and a signed link are remembered for 5 minutes — a page with many thumbnails
// then costs one lookup per picture at most once, and the browser keeps the redirect for a few minutes too
const linkCache = new Map();
const DOC_TABLE = { order: 'orders', request: 'requests', quote: 'quotes', shipment: 'shipments', rfq: 'rfqs' };
/** A Manager reaches a file only through a record that is theirs (everything else, e.g. product photos, is shared). */
async function docAllowed(user, id) {
  if (!isManager(user)) return true;
  const { data: d } = await rawDb.from('documents').select('entity_type, entity_id').eq('id', id).maybeSingle();
  if (!d) return false;
  let type = d.entity_type, eid = d.entity_id;
  if (type === 'freight_cost') { const { data: c } = await rawDb.from('freight_costs').select('shipment_id').eq('id', eid).maybeSingle(); if (!c) return false; type = 'shipment'; eid = c.shipment_id; }
  const table = DOC_TABLE[type];
  if (!table) return true;
  const { data } = await rawDb.from(table).select('id').eq('id', eid).eq('owner_id', user.id).maybeSingle();
  return !!data;
}
r.get('/:id/download', async (req, res) => {
  if (!(await docAllowed(req.user, req.params.id))) return res.status(404).send('Not found');
  const hit = linkCache.get(req.params.id);
  let url = hit && hit.until > Date.now() ? hit.url : null;
  if (!url) {
    const { data: doc } = await admin.from('documents').select('storage_path').eq('id', req.params.id).single();
    if (!doc) return res.status(404).send('Not found');
    try { url = await signedUrl(doc.storage_path); }
    catch (e) { res.set('Cache-Control', 'no-store'); return res.status(404).send('File not found in storage'); }   // the record exists but the stored file is gone
    if (linkCache.size > 2000) linkCache.clear();
    linkCache.set(req.params.id, { url, until: Date.now() + 300e3 });
  }
  res.set('Cache-Control', 'private, max-age=240');
  res.redirect(url);
});

r.post('/:id/kind', async (req, res) => {
  const to = safeBack(req.body.redirect);
  if (!(await docAllowed(req.user, req.params.id))) return res.status(404).send('Not found');
  const k = req.body.kind;
  if (!DOC_KINDS.includes(k)) return back(res, to, { err: 'Unknown category.' });
  const patch = { kind: k };
  if (NEVER_CLIENT_KINDS.includes(k)) patch.client_visible = false;   // internal categories are never shown to the client
  await admin.from('documents').update(patch).eq('id', req.params.id);
  back(res, to);
});

r.post('/:id/toggle', async (req, res) => {
  const { data: doc } = await admin.from('documents').select('client_visible, kind').eq('id', req.params.id).single();
  if (doc && !NEVER_CLIENT_KINDS.includes(doc.kind)) await admin.from('documents').update({ client_visible: !doc.client_visible }).eq('id', req.params.id);
  back(res, safeBack(req.body.redirect));
});

r.post('/:id/delete', async (req, res) => {
  if (levelOf(req.user) !== 'admin') {   // only an Admin deletes what somebody else uploaded
    const { data: d } = await rawDb.from('documents').select('uploaded_by').eq('id', req.params.id).maybeSingle();
    if (!(await docAllowed(req.user, req.params.id))) return res.status(404).send('Not found');
    if (d && d.uploaded_by !== req.user.id) return back(res, safeBack(req.body.redirect), { err: 'You can only delete files you uploaded yourself. Ask an Admin.' });
  }
  await deleteDocument(req.params.id);
  linkCache.delete(req.params.id);
  back(res, safeBack(req.body.redirect), { msg: 'File deleted.' });
});

export default r;
