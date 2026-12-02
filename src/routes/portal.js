import { Router } from '../lib/router.js';
import multer from '../lib/multer-utf8.js';
import { requireClient } from '../middleware/auth.js';
import { admin } from '../lib/supabase.js';
import { log } from '../lib/activity.js';
import { aiEnabled, extractProductInfo } from '../lib/ai.js';
import { companyAiOn } from '../lib/ai-access.js';
import { combineQuotes, dropReplaced, poLinesFromCombined, quotationPdf, shownOf } from '../lib/combined-quote.js';
import { getCompany, poFromQuote, poPdf, totalOf, text as txt } from '../lib/purchase.js';
import { staffEmails } from '../lib/request-changes.js';
import { sendEmail } from '../lib/mailer.js';
import { poSubmittedEmail, paymentSubmittedEmail, newRequestEmail } from '../lib/email-templates.js';
import { nextInstalment } from '../lib/payments.js';
import { recalcOrder } from '../lib/payments-db.js';
const appUrl = () => (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
import { uploadDocument, signedUrl } from '../lib/storage.js';
import { parseItems, validateItems, requestTitle, splitFiles, UNITS } from '../lib/request-items.js';
import { parseOrderInfo, validateOrder, validateOrderItems, buildPortalOrder, awaitingPrices, orderInfoRows, orderInfoText, INCOTERMS, TRANSPORT } from '../lib/order-request.js';
import { EDITABLE, DELIVERY, snapshot, buildRevision, diff } from '../lib/request-revisions.js';
import { dropRevisionFiles, notifyStaffOfChange } from '../lib/request-changes.js';
const deliveryOf = v => (DELIVERY[v] ? v : null);
const headerFrom = (f, items) => ({
  title: requestTitle(f.title, items), description: String(f.description || '').trim() || null,
  destination_country: String(f.destination_country || '').trim() || null, destination_city: String(f.destination_city || '').trim() || null,
  needed_by: f.needed_by || null, delivery_mode: deliveryOf(f.delivery_mode), target_currency: CURRENCY_OK.includes(f.target_currency) ? f.target_currency : 'USD',
});
const CURRENCY_OK = ['USD', 'EUR', 'GBP', 'CNY'];
import { validateCompany, COMPANY_FIELDS } from '../lib/company.js';

const r = Router();
// requests started by staff (IRQ-…) stay hidden from the client until a quote has been sent
const visibleReq = x => !(String(x.ref || '').startsWith('IRQ-') && ['new', 'reviewing'].includes(x.status));
// Explicit column lists: clients have column-level grants only (see migration 0002).
const REQ = 'id, ref, title, description, quantity, target_unit_price, target_currency, destination_country, destination_city, needed_by, delivery_mode, status, created_at, updated_at';
const QUOTE = 'id, request_id, request_item_id, quantity, sell_currency, unit_price, freight_estimate, duties_estimate, other_costs, landed_unit_price, freight_mode, incoterm, lead_time_days, valid_until, status, notes, created_at';
const ORDER = 'id, order_no, request_id, status, currency, subtotal, client_notes, expected_ship_date, payment_status, amount_due, amount_paid, payment_due_date, payment_schedule, created_at, updated_at';
const ITEM = 'id, description, quantity, unit_price, hs_code';
const SHIP = 'id, order_id, mode, incoterm, origin_port, destination_port, container_no, tracking_no, bl_no, export_declaration_no, export_official, etd, eta, atd, ata, status, gross_weight_kg, volume_cbm, cartons, created_at';
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 40 } });
r.use(requireClient);
r.use(async (req, res, next) => { try { res.locals.aiOn = await companyAiOn('organization', req.user.org_id); } catch { res.locals.aiOn = false; } next(); });

// Everything here uses req.db (the user's token) so Supabase RLS enforces org scoping.

// ---- company details (required on the company's first sign-in) ----
r.get('/company', async (req, res) => {
  const { data: org } = await admin.from('organizations').select('*, completer:profiles!organizations_details_completed_by_fkey(full_name, email)').eq('id', req.user.org_id).single();
  res.render('portal/company', { title: 'Company details', org: org || {}, form: org || {}, errors: {}, first: !org?.details_completed_at, saved: req.query.saved });
});
r.post('/company', async (req, res) => {
  const { data: org } = await admin.from('organizations').select('*').eq('id', req.user.org_id).single();
  const { data, errors } = validateCompany(req.body);
  if (Object.keys(errors).length) {
    return res.status(400).render('portal/company', { title: 'Company details', org, form: { ...org, ...data }, errors, first: !org?.details_completed_at, saved: false });
  }
  let first = !org.details_completed_at;
  const patch = Object.fromEntries(COMPANY_FIELDS.map(k => [k, data[k]]));
  if (first) Object.assign(patch, { details_completed_at: new Date().toISOString(), details_completed_by: req.user.id });
  let error;
  if (first) {
    // "completed" is recorded once: the update only matches while details_completed_at is still empty, so a double click / second tab cannot log it twice
    const r1 = await admin.from('organizations').update(patch).eq('id', req.user.org_id).is('details_completed_at', null).select('id');
    error = r1.error;
    if (!error && !(r1.data || []).length) {            // someone (the same person, a moment ago) already completed it: save as a normal update
      first = false;
      delete patch.details_completed_at; delete patch.details_completed_by;
      ({ error } = await admin.from('organizations').update(patch).eq('id', req.user.org_id));
    }
  } else ({ error } = await admin.from('organizations').update(patch).eq('id', req.user.org_id));
  if (error) return res.status(400).render('portal/company', { title: 'Company details', org, form: { ...org, ...data }, errors: { _: error.message }, first, saved: false });
  await log({ entityType: 'organization', entityId: req.user.org_id, action: first ? 'company_details_completed' : 'company_details_updated', actorId: req.user.id, detail: { note: data.name } });
  res.redirect(first ? '/portal?msg=' + encodeURIComponent('Thanks — your company details are saved. Welcome to Lumi Trade!') : '/portal/company?saved=1');
});

r.get('/', async (req, res) => {
  const [{ data: requestsRaw }, { data: orders }] = await Promise.all([
    req.db.from('requests').select(REQ).order('created_at', { ascending: false }).limit(30),
    req.db.from('orders').select(`${ORDER}, shipments(eta, status)`).order('created_at', { ascending: false }).limit(10),
  ]);
  const orderIds = await orderRequestIds(req.user.org_id, requestsRaw);   // orders sent before migration 0043 are still stored as requests
  const requests = (requestsRaw || []).filter(visibleReq).filter(x => !orderIds.has(x.id)).slice(0, 10);
  const open = (orders || []).filter(o => !['delivered', 'closed', 'cancelled'].includes(o.status));
  // counts over everything, not just the 10 most recent
  const [{ data: allReq }, { data: allOrd }] = await Promise.all([
    req.db.from('requests').select('id, status, ref, title'), req.db.from('orders').select('status, subtotal'),
  ]);
  const kpi = {
    openRequests: (allReq || []).filter(visibleReq).filter(x => !orderIds.has(x.id)).filter(x => ['new', 'reviewing'].includes(x.status)).length,
    quotesWaiting: (allReq || []).filter(visibleReq).filter(x => !orderIds.has(x.id)).filter(x => x.status === 'quoted').length,
    inProgress: (allOrd || []).filter(x => !isReview(x)).filter(x => ['new', 'confirmed', 'deposit_paid', 'in_production', 'qc', 'packed'].includes(x.status)).length,
    onTheWay: (allOrd || []).filter(x => ['shipped', 'in_transit', 'customs'].includes(x.status)).length,
  };
  res.render('portal/dashboard', { title: 'Overview', requests: requests || [], orders: (orders || []).map(o => ({ ...o, review: isReview(o) })), openCount: open.length, kpi });
});

// ---- requests ----
// Orders sent from "New order" are stored as requests (kind = 'order', or a "[Order] " title before migration 0042);
// they are listed under My orders, not My requests.
async function orderRequestIds(orgId, rows) {
  const ids = new Set((rows || []).filter(x => String(x.title || '').startsWith('[Order] ')).map(x => x.id));
  try { const { data } = await admin.from('requests').select('id').eq('org_id', orgId).eq('kind', 'order'); (data || []).forEach(x => ids.add(x.id)); } catch { /* migration not run */ }
  return ids;
}
r.get('/requests', async (req, res) => {
  const { data } = await req.db.from('requests').select(REQ).order('created_at', { ascending: false });
  const orderIds = await orderRequestIds(req.user.org_id, data);
  const all = (data || []).filter(visibleReq).filter(x => !orderIds.has(x.id));
  const groups = {
    all: () => true,
    open: x => ['new', 'reviewing'].includes(x.status),
    quoted: x => x.status === 'quoted',
    accepted: x => x.status === 'accepted',
    closed: x => ['declined', 'cancelled'].includes(x.status),
  };
  const tab = groups[req.query.tab] ? req.query.tab : 'all';
  const q = String(req.query.q || '').trim().toLowerCase();
  const list = all.filter(groups[tab]).filter(x => !q || `${x.ref} ${x.title}`.toLowerCase().includes(q));
  const counts = Object.fromEntries(Object.entries(groups).map(([k, f]) => [k, all.filter(f).length]));
  res.render('portal/requests', { title: 'My requests', requests: list, counts, tab, q });
});

const newForm = (res, extra = {}) => res.render('portal/request_form', { title: 'New request', error: null, form: {}, items: [{}], units: UNITS, ...extra });
r.get('/requests/new', (req, res) => newForm(res));

// optional: read a product's photo / PDF with AI and suggest name, SKU and details (nothing is saved here)
r.post('/requests/ai-fill', upload.array('files', 4), async (req, res) => {
  if (!res.locals.aiOn) return res.status(403).json({ error: 'AI is not switched on for your company. Please contact Lumi Trade.' });
  const IMG = /^image\/(png|jpe?g|gif|webp)$/i;
  const files = (req.files || []).flatMap(f => (f.mimetype === 'application/pdf' || /\.pdf$/i.test(f.originalname) ? [{ pdf: f.buffer }] : IMG.test(f.mimetype) ? [{ data: f.buffer, mediaType: f.mimetype.replace('jpg', 'jpeg') }] : []));
  if (!files.length) return res.status(400).json({ error: 'Add a photo or a PDF of the product first.' });
  try {
    const out = await extractProductInfo({ files, name: String(req.body.name || '').slice(0, 300), description: String(req.body.description || '').slice(0, 3000) }, { type: 'organization', id: req.user.org_id });
    res.json({ name: out.name, sku: out.sku, description: out.description });
  } catch (e) { res.status(502).json({ error: `AI could not read the files: ${e.message}` }); }
});

r.post('/requests', upload.any(), async (req, res) => {
  const f = req.body;
  const items = parseItems(f);
  const bad = validateItems(items);
  const again = error => newForm(res.status(400), { error, form: f, items: items.length ? items : [{}] });
  if (bad) return again(bad);
  if ((req.files || []).length > 40) return again('Too many files — up to 40 per request.');
  const single = items.length === 1 ? items[0] : null;
  const { data, error } = await req.db.from('requests').insert({
    org_id: req.user.org_id, created_by: req.user.id,
    title: requestTitle(f.title, items), description: String(f.description || '').trim() || null,
    quantity: single?.quantity ?? null, target_unit_price: single?.target_unit_price ?? null,
    target_currency: CURRENCY_OK.includes(f.target_currency) ? f.target_currency : 'USD',
    destination_country: f.destination_country, destination_city: f.destination_city, needed_by: f.needed_by || null,
    delivery_mode: deliveryOf(f.delivery_mode),
  }).select('id').single();
  if (error) return again(error.message);

  const { data: saved, error: iErr } = await admin.from('request_items')
    .insert(items.map((it, i) => ({ request_id: data.id, position: i, name: it.name, sku: it.sku, description: it.description, quantity: it.quantity, unit: it.unit, target_unit_price: it.target_unit_price })))
    .select('id, position');
  if (iErr) console.error(`[request] ${data.id}: products not saved: ${iErr.message}`);
  const idByKey = {};
  (saved || []).forEach(row => { idByKey[items[row.position].key] = row.id; });

  const { general, byKey } = splitFiles(req.files);
  const uploads = [...general.map(file => ({ file, itemId: null })),
    ...Object.entries(byKey).flatMap(([k, fs]) => fs.map(file => ({ file, itemId: idByKey[k] || null })))];
  for (const { file, itemId } of uploads) {
    const kind = file.mimetype?.startsWith('image/') ? 'product_photo' : 'other';
    try {
      const doc = await uploadDocument({ file, entityType: 'request', entityId: data.id, kind, uploadedBy: req.user.id });
      if (itemId) await admin.from('documents').update({ request_item_id: itemId }).eq('id', doc.id);
    } catch (e) { console.error(`[request] ${data.id}: upload ${file.originalname} failed: ${e.message}`); }
  }
  await log({ entityType: 'request', entityId: data.id, action: 'created', actorId: req.user.id, clientVisible: true, detail: { products: items.length } });
  try {   // tell the team a new request has arrived (never blocks the client)
    const { data: rq } = await admin.from('requests').select('id, ref, title, assigned_to').eq('id', data.id).single();
    const { data: org } = await admin.from('organizations').select('name').eq('id', req.user.org_id).maybeSingle();
    const to = await staffEmails(rq || {});
    if (to.length && rq) await sendEmail({ to, ...newRequestEmail({ request: rq, orgName: org?.name, who: req.user.full_name || req.user.email, products: items.length, url: `${appUrl()}/admin/sourcing/${rq.id}` }) });
  } catch (e) { console.error(`[request] email to staff failed: ${e.message}`); }
  res.redirect(`/portal/requests/${data.id}`);
});

// two or more quotes in the same state are shown to the client as one quotation with a grand total
function bundlesFor(quotes, items) {
  const nameOf = q => items.find(i => i.id === q.request_item_id)?.name || 'Item', skuOf = q => items.find(i => i.id === q.request_item_id)?.sku || '';
  const group = st => { const qs = quotes.filter(q => q.status === st); if (qs.length < 2) return null; const c = combineQuotes(qs, { nameOf, skuOf }); return c.mixed ? null : { ...c, ids: qs.map(q => q.id) }; };
  return { sent: group('sent'), accepted: group('accepted') };
}

r.get('/requests/:id', async (req, res) => {
  const { data: request } = await req.db.from('requests').select(REQ).eq('id', req.params.id).single();
  if (!request) return res.status(404).render('error', { title: 'Not found', message: 'Request not found.' });
  const [{ data: quotes }, { data: docs }, { data: events }, { data: items }, { data: revs }] = await Promise.all([
    req.db.from('quotes').select(QUOTE).eq('request_id', request.id).order('created_at', { ascending: false }),
    req.db.from('documents').select('*').eq('entity_type', 'request').eq('entity_id', request.id).order('created_at'),
    req.db.from('activity_log').select('*').eq('entity_type', 'request').eq('entity_id', request.id).order('created_at', { ascending: false }),
    req.db.from('request_items').select('*').eq('request_id', request.id).order('position'),
    req.db.from('request_revisions').select('*').eq('request_id', request.id).order('created_at', { ascending: false }).limit(1),
  ]);
  const { data: pos } = await admin.from('purchase_orders').select('id, po_no, quote_id, status').eq('request_id', request.id).eq('org_id', req.user.org_id).in('status', ['draft', 'submitted', 'approved']);
  const shown = dropReplaced(quotes || []).map(q => ({ ...q, shown: shownOf(q) }));
  const bundles = bundlesFor(shown, items || []);
  const last = revs?.[0] || null;
  let orderRows = [];
  try { const { data: oi } = await admin.from('requests').select('kind, order_info').eq('id', request.id).eq('org_id', req.user.org_id).maybeSingle(); if (oi?.kind === 'order') orderRows = orderInfoRows(oi.order_info, request.delivery_mode); } catch { /* migration 0042 not run */ }
  const pending = last?.status === 'pending' ? last : null;
  const pendingDiff = pending ? diff(snapshot(request, items || []), pending.data) : null;
  res.render('portal/request_detail', {
    title: request.ref, request, orderRows, placed: !!req.query.placed, pos: pos || [], bundles, quotes: shown, docs: (docs || []).filter(d => !d.revision_id), events: events || [], items: items || [],
    pending, pendingDiff, lastDecision: last && ['approved', 'rejected'].includes(last.status) ? last : null, canEdit: EDITABLE.includes(request.status),
  });
});

// ---- client edits a request; an admin approves the change ----
async function editState(req, id) {
  const { data: request } = await req.db.from('requests').select(`${REQ}, org_id`).eq('id', id).single();
  if (!request) return {};
  const [{ data: items }, { data: docs }, { data: pend }] = await Promise.all([
    req.db.from('request_items').select('*').eq('request_id', id).order('position'),
    req.db.from('documents').select('id, title, mime_type, request_item_id, revision_id').eq('entity_type', 'request').eq('entity_id', id).order('created_at'),
    req.db.from('request_revisions').select('*').eq('request_id', id).eq('status', 'pending').maybeSingle(),
  ]);
  return { request, items: items || [], docs: docs || [], pending: pend || null };
}

function editView(res, st, extra = {}) {
  const { request, items, docs, pending } = st;
  const base = pending ? pending.data : snapshot(request, items);
  const legacy = !items.length && !pending; // request made before multi-product support
  const formItems = legacy ? [{ name: request.title, description: request.description, quantity: request.quantity, unit: 'pcs', target_unit_price: request.target_unit_price }] : base.items;
  const removing = new Set(pending?.data.remove_doc_ids || []);
  const newDocItem = Object.fromEntries((pending?.data.new_docs || []).map(n => [n.doc, n.item]));
  const files = docs
    .filter(d => !d.revision_id || d.revision_id === pending?.id)
    .map(d => ({ id: d.id, title: d.title, mime_type: d.mime_type, pending: !!d.revision_id, removing: removing.has(d.id),
      item: d.revision_id ? (newDocItem[d.id] || null) : (d.request_item_id || null) }));
  res.render('portal/request_form', {
    title: `Edit ${request.ref}`, mode: 'edit', request, error: null, units: UNITS, files,
    form: { ...base, title: base.title, description: legacy ? null : base.description }, items: formItems, ...extra,
  });
}

r.get('/requests/:id/edit', async (req, res) => {
  const st = await editState(req, req.params.id);
  if (!st.request) return res.status(404).render('error', { title: 'Not found', message: 'Request not found.' });
  if (!EDITABLE.includes(st.request.status)) return res.redirect(`/portal/requests/${st.request.id}?err=` + encodeURIComponent('This request can no longer be changed. Send us a new request instead.'));
  editView(res, st);
});

r.post('/requests/:id/edit', upload.any(), async (req, res) => {
  const st = await editState(req, req.params.id);
  const { request, items: curItems, docs, pending } = st;
  if (!request) return res.status(404).render('error', { title: 'Not found', message: 'Request not found.' });
  if (!EDITABLE.includes(request.status)) return res.redirect(`/portal/requests/${request.id}`);
  const f = req.body;
  const parsed = parseItems(f);
  const bad = validateItems(parsed) || ((req.files || []).length > 40 ? 'Too many files — up to 40 per change.' : null);
  if (bad) return editView(res.status(400), st, { error: bad, form: { ...f }, items: parsed.length ? parsed : [{}] });

  const data = buildRevision(headerFrom(f, parsed), parsed, curItems.map(i => i.id));
  const refOfKey = Object.fromEntries(data.items.map(it => [it.key, it.id || it.tmp]));
  const liveRefs = new Set(data.items.map(it => it.id || it.tmp));
  const ticked = new Set([].concat(f.remove_docs || []).map(String));

  // files already approved that the client wants gone (applied on approval)
  data.remove_doc_ids = docs.filter(d => !d.revision_id && ticked.has(d.id)).map(d => d.id);
  // files from the earlier pending version: keep unless ticked or their product was removed
  const dropNow = [];
  for (const nd of pending?.data.new_docs || []) {
    if (ticked.has(nd.doc) || (nd.item && !liveRefs.has(nd.item))) dropNow.push(nd.doc); else data.new_docs.push(nd);
  }
  data.items.forEach(it => { delete it.key; });

  const uploads = (req.files || []).length;
  const d = diff(snapshot(request, curItems), { ...data, new_docs: [...data.new_docs, ...Array(uploads).fill({})] });
  if (d.empty) {
    if (pending) {
      await dropRevisionFiles(pending.id);
      await admin.from('request_revisions').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', pending.id);
      return res.redirect(`/portal/requests/${request.id}?msg=` + encodeURIComponent('Nothing differs from the current request, so the pending change was withdrawn.'));
    }
    return res.redirect(`/portal/requests/${request.id}?msg=` + encodeURIComponent('Nothing changed.'));
  }

  let revId = pending?.id;
  if (pending) {
    if (dropNow.length) await dropRevisionFiles(pending.id, dropNow);
    const { error } = await admin.from('request_revisions').update({ data, created_by: req.user.id, updated_at: new Date().toISOString() }).eq('id', pending.id);
    if (error) return editView(res.status(400), st, { error: error.message });
  } else {
    const { data: rev, error } = await admin.from('request_revisions').insert({ request_id: request.id, created_by: req.user.id, data }).select('id').single();
    if (error) return editView(res.status(400), st, { error: /request_revisions/.test(error.message) ? 'Editing is not switched on yet (database update 0010 missing).' : error.message });
    revId = rev.id;
  }

  // new uploads belong to the pending change until it is approved
  const { general, byKey } = splitFiles(req.files);
  const ups = [...general.map(file => ({ file, item: null })), ...Object.entries(byKey).flatMap(([k, fs]) => fs.map(file => ({ file, item: refOfKey[k] || null })))];
  for (const { file, item } of ups) {
    try {
      const doc = await uploadDocument({ file, entityType: 'request', entityId: request.id, kind: file.mimetype?.startsWith('image/') ? 'product_photo' : 'other', uploadedBy: req.user.id });
      await admin.from('documents').update({ revision_id: revId }).eq('id', doc.id);
      data.new_docs.push({ doc: doc.id, item });
    } catch (e) { console.error(`[revision] upload ${file.originalname}: ${e.message}`); }
  }
  if (ups.length) await admin.from('request_revisions').update({ data }).eq('id', revId);

  await log({ entityType: 'request', entityId: request.id, action: pending ? 'changes_updated' : 'changes_submitted', actorId: req.user.id, clientVisible: true });
  notifyStaffOfChange(request, req.user).catch(e => console.error(`[revision] notify: ${e.message}`));
  res.redirect(`/portal/requests/${request.id}?msg=` + encodeURIComponent('Changes sent for approval. We will update the offer once they are approved.'));
});

r.post('/requests/:id/edit/withdraw', async (req, res) => {
  const { data: pend } = await req.db.from('request_revisions').select('id, request_id').eq('request_id', req.params.id).eq('status', 'pending').maybeSingle();
  if (pend) {
    await dropRevisionFiles(pend.id);
    await admin.from('request_revisions').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', pend.id);
    await log({ entityType: 'request', entityId: pend.request_id, action: 'changes_withdrawn', actorId: req.user.id, clientVisible: true });
  }
  res.redirect(`/portal/requests/${req.params.id}?msg=` + encodeURIComponent('Pending changes withdrawn.'));
});

// client accepts / rejects a sent quote
r.post('/quotes/:id/:decision(accept|reject)', async (req, res) => {
  const { data: quote } = await req.db.from('quotes').select('id, status, request_id').eq('id', req.params.id).single();
  if (!quote || quote.status !== 'sent') return res.status(400).render('error', { title: 'Not allowed', message: 'This quote cannot be changed.' });
  const accept = req.params.decision === 'accept';
  await admin.from('quotes').update({ status: accept ? 'accepted' : 'rejected' }).eq('id', quote.id);
  await admin.from('requests').update({ status: accept ? 'accepted' : 'quoted' }).eq('id', quote.request_id);
  await log({ entityType: 'request', entityId: quote.request_id, action: accept ? 'quote_accepted' : 'quote_rejected', actorId: req.user.id, clientVisible: true, detail: { quote_id: quote.id } });
  res.redirect(`/portal/requests/${quote.request_id}`);
});

// the client accepts or rejects all sent lines of a request in one click
r.post('/requests/:rid/quotes/:decision(accept|reject)', async (req, res) => {
  const { data: request } = await req.db.from('requests').select('id').eq('id', req.params.rid).maybeSingle();
  const { data: sentAll } = request ? await req.db.from('quotes').select('id, request_item_id, product_id, status, created_at').eq('request_id', request.id).eq('status', 'sent') : { data: [] };
  const sent = dropReplaced(sentAll || []);
  if (!sent?.length) return res.status(400).render('error', { title: 'Not allowed', message: 'There is no quotation waiting for your answer.' });
  const accept = req.params.decision === 'accept';
  await admin.from('quotes').update({ status: accept ? 'accepted' : 'rejected' }).in('id', sent.map(q => q.id));
  await admin.from('requests').update({ status: accept ? 'accepted' : 'quoted' }).eq('id', request.id);
  await log({ entityType: 'request', entityId: request.id, action: accept ? 'quote_accepted' : 'quote_rejected', actorId: req.user.id, clientVisible: true, detail: { note: `${sent.length} lines` } });
  res.redirect(`/portal/requests/${request.id}`);
});

async function clientQuotation(req, statuses) {
  const { data: request } = await req.db.from('requests').select(REQ).eq('id', req.params.rid).maybeSingle();
  if (!request) return null;
  let [{ data: quotes }, { data: items }, { data: org }] = await Promise.all([
    req.db.from('quotes').select(QUOTE).eq('request_id', request.id).in('status', statuses).order('created_at'),
    req.db.from('request_items').select('id, name, sku').eq('request_id', request.id),
    admin.from('organizations').select('*').eq('id', req.user.org_id).single(),
  ]);
  const it = q => (items || []).find(i => i.id === q.request_item_id);
  quotes = dropReplaced(quotes || []);
  const combined = combineQuotes(quotes || [], { nameOf: q => it(q)?.name || 'Item', skuOf: q => it(q)?.sku || '' });
  return { request, org, quotes: quotes || [], combined };
}
r.get('/requests/:rid/quote.pdf', async (req, res) => {
  const x = await clientQuotation(req, ['sent', 'accepted']);
  if (!x || !x.quotes.length) return res.status(404).render('error', { title: 'Not found', message: 'Quotation not found.' });
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${x.request.ref}-quotation.pdf"` });
  res.send(Buffer.from(quotationPdf({ request: x.request, combined: x.combined, org: x.org, company: await getCompany(admin) })));
});

// one purchase order for all accepted lines
r.get('/requests/:rid/po', async (req, res) => {
  const x = await clientQuotation(req, ['accepted']);
  if (!x || x.quotes.length < 2 || x.combined.mixed) return res.status(400).render('error', { title: 'Not allowed', message: 'Accept the quotation first, then you can send your purchase order.' });
  const { data: live } = await admin.from('purchase_orders').select('id').eq('request_id', x.request.id).eq('org_id', req.user.org_id).is('quote_id', null).in('status', ['draft', 'submitted', 'approved']).limit(1);
  if (live?.length) return res.redirect(`/portal/po/${live[0].id}`);
  const c = x.combined;
  const base = poFromQuote({ quote: { quantity: 1, unit_price: 0, sell_currency: c.currency, incoterm: c.incoterm, lead_time_days: c.lead_time_days }, request: x.request, org: x.org, profile: req.user });
  const { data: po, error } = await admin.from('purchase_orders').insert({ ...base, lines: poLinesFromCombined(c), quote_id: null, request_id: x.request.id, org_id: req.user.org_id, created_by: req.user.id }).select('id').single();
  if (error) return res.status(500).render('error', { title: 'Could not create the PO', message: error.message });
  await log({ entityType: 'request', entityId: x.request.id, action: 'po_created', actorId: req.user.id, clientVisible: true });
  res.redirect(`/portal/po/${po.id}`);
});

// ---- purchase orders: after accepting a quote the client sends a PO ----
const ownPo = async (req, id) => {
  const { data } = await admin.from('purchase_orders').select('*').eq('id', id).eq('org_id', req.user.org_id).maybeSingle();
  return data;
};
r.get('/quotes/:id/po', async (req, res) => {
  const { data: quote } = await req.db.from('quotes').select(QUOTE).eq('id', req.params.id).single();
  if (!quote || quote.status !== 'accepted') return res.status(400).render('error', { title: 'Not allowed', message: 'Accept the quote first, then you can send your purchase order.' });
  const { data: live } = await admin.from('purchase_orders').select('id').eq('quote_id', quote.id).in('status', ['draft', 'submitted', 'approved']).maybeSingle();
  if (live) return res.redirect(`/portal/po/${live.id}`);
  const [{ data: request }, { data: item }, { data: product }, { data: org }] = await Promise.all([
    req.db.from('requests').select('id, ref, title').eq('id', quote.request_id).single(),
    quote.request_item_id ? req.db.from('request_items').select('name, sku, unit').eq('id', quote.request_item_id).maybeSingle() : { data: null },
    admin.from('quotes').select('products(name, sku)').eq('id', quote.id).single().then(x => ({ data: x.data?.products || null })),
    admin.from('organizations').select('*').eq('id', req.user.org_id).single(),
  ]);
  const base = poFromQuote({ quote, item, product, request, org, profile: req.user });
  const { data: po, error } = await admin.from('purchase_orders').insert({ ...base, quote_id: quote.id, request_id: quote.request_id, org_id: req.user.org_id, created_by: req.user.id }).select('id').single();
  if (error) return res.status(500).render('error', { title: 'Could not create the PO', message: error.message });
  await log({ entityType: 'request', entityId: quote.request_id, action: 'po_created', actorId: req.user.id, clientVisible: true });
  res.redirect(`/portal/po/${po.id}`);
});
r.get('/po/:id', async (req, res) => {
  const po = await ownPo(req, req.params.id);
  if (!po) return res.status(404).render('error', { title: 'Not found', message: 'Purchase order not found.' });
  const [{ data: request }, { data: order }] = await Promise.all([
    req.db.from('requests').select('id, ref, title').eq('id', po.request_id).single(),
    po.order_id ? req.db.from('orders').select('id, order_no').eq('id', po.order_id).maybeSingle() : { data: null },
  ]);
  res.render('portal/po', { title: po.po_no, po, request: request || { id: po.request_id, ref: '' }, order, msg: req.query.msg, err: req.query.err });
});
r.get('/po/:id/pdf', async (req, res) => {
  const po = await ownPo(req, req.params.id);
  if (!po) return res.status(404).render('error', { title: 'Not found', message: 'Purchase order not found.' });
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${po.po_no}.pdf"` });
  res.send(poPdf(po, await getCompany(admin)));
});
r.post('/po/:id', async (req, res) => {
  const po = await ownPo(req, req.params.id);
  if (!po) return res.status(404).render('error', { title: 'Not found', message: 'Purchase order not found.' });
  const back_ = (m, k = 'msg') => res.redirect(`/portal/po/${po.id}?${k}=` + encodeURIComponent(m));
  if (po.status !== 'draft') return back_('This purchase order was already sent.', 'err');
  const b = req.body, s = (v, n = 300) => String(v ?? '').trim().slice(0, n);
  const client = { ...po.client, contact: s(b.contact, 120), email: s(b.email, 200), phone: s(b.phone, 60), ref: s(b.ref, 60), address: s(b.address, 500), delivery_address: s(b.delivery_address, 500) };
  const patch = { client, client_notes: txt(b.client_notes), updated_at: new Date().toISOString() };
  if (b.do === 'send') {
    if (!client.contact || !/@/.test(client.email)) { await admin.from('purchase_orders').update(patch).eq('id', po.id); return back_('Enter a contact person and an email address first.', 'err'); }
    const sent = { ...po, ...patch, status: 'submitted', submitted_at: new Date().toISOString() };
    await admin.from('purchase_orders').update({ ...patch, status: 'submitted', submitted_at: sent.submitted_at }).eq('id', po.id);
    await log({ entityType: 'request', entityId: po.request_id, action: 'po_submitted', actorId: req.user.id, clientVisible: true, detail: { po_no: po.po_no } });
    try {
      const { data: rq } = await admin.from('requests').select('id, ref, title, assigned_to').eq('id', po.request_id).single();
      const to = await staffEmails(rq);
      const company = await getCompany(admin);
      if (to.length) await sendEmail({ to, ...poSubmittedEmail({ po: { ...sent, total: totalOf(sent.lines) }, orgName: client.company, who: client.contact || req.user.email, url: `${appUrl()}/admin/po/${po.id}` }),
        attachments: [{ filename: `${po.po_no}.pdf`, content: poPdf(sent, company).toString('base64') }] });
    } catch (e) { console.error(`[po] email to staff failed: ${e.message}`); }
    return back_('Purchase order sent to Lumi Trade. We will review it and confirm your order.');
  }
  await admin.from('purchase_orders').update(patch).eq('id', po.id);
  back_('Draft saved.');
});

// ---- New order: the client sends an order (products, delivery, their PO) that the team reviews ----
// Stored as a sourcing request marked kind = 'order' (migration 0042); without the migration the details go into the description.
async function previousItems(orgId) {
  try {
    const { data } = await admin.from('order_items').select('description, quantity, products(name, sku), orders!inner(org_id, created_at)').eq('orders.org_id', orgId).order('id', { ascending: false }).limit(120);
    const seen = new Set(), out = [];
    for (const x of data || []) {
      const name = x.products?.name || x.description; const key = String(name || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue; seen.add(key);
      out.push({ name, sku: x.products?.sku || '', quantity: x.quantity });
    }
    return out.slice(0, 30);
  } catch { return []; }
}
const orderForm = async (req, res, extra = {}) => {
  const { data: org } = await admin.from('organizations').select('name, country, city, delivery_address, default_currency').eq('id', req.user.org_id).maybeSingle();
  const form = { destination_country: org?.country || '', destination_city: org?.city || '', delivery_address: org?.delivery_address || '', target_currency: org?.default_currency || 'USD',
    contact: req.user.full_name || '', email: req.user.email || '', phone: req.user.phone || '', incoterm: 'CIF', delivery_mode: 'sea', ...(extra.form || {}) };
  res.render('portal/order_new', { title: 'New order', error: null, items: [{}], units: UNITS, incoterms: INCOTERMS, transport: TRANSPORT, previous: await previousItems(req.user.org_id), ...extra, form });
};
r.get('/orders/new', (req, res) => orderForm(req, res));
r.post('/orders', upload.any(), async (req, res) => {
  const f = req.body, items = parseItems(f), info = parseOrderInfo(f);
  const again = error => orderForm(req, res.status(400), { error, form: { ...f, ...info }, items: items.length ? items : [{}] }).catch(() => res.status(500).render('error', { title: 'Error', message: error }));
  const bad = validateItems(items) || validateOrderItems(items) || validateOrder(info, f);
  if (bad) return again(bad);
  if ((req.files || []).length > 20) return again('Too many files — up to 20 per order.');
  const { general } = splitFiles(req.files);
  const saveFiles = async (entityType, id) => {
    for (const file of general) {
      try { await uploadDocument({ file, entityType, entityId: id, kind: file.mimetype?.startsWith('image/') ? 'product_photo' : 'other', uploadedBy: req.user.id }); }
      catch (e) { console.error(`[order] ${id}: upload ${file.originalname} failed: ${e.message}`); }
    }
  };
  const notify = async (ref, title, url, assigned) => {
    try {
      const { data: org } = await admin.from('organizations').select('name').eq('id', req.user.org_id).maybeSingle();
      const to = await staffEmails({ assigned_to: assigned || null });
      if (to.length) await sendEmail({ to, ...newRequestEmail({ request: { ref, title }, orgName: org?.name, who: req.user.full_name || req.user.email, products: items.length, kind: 'order', url }) });
    } catch (e) { console.error(`[order] email to staff failed: ${e.message}`); }
  };

  // 1) a real order (migration 0043): status 'new', shown in My orders and in the team's Orders list
  const built = buildPortalOrder({ orgId: req.user.org_id, userId: req.user.id, form: f, info, items, currencyOk: CURRENCY_OK });
  const ins = await admin.from('orders').insert(built.order).select('id, order_no').single();
  if (!ins.error) {
    const oid = ins.data.id;
    const { error: iErr } = await admin.from('order_items').insert(built.items.map(x => ({ ...x, order_id: oid })));
    if (iErr) {   // never keep an order without its products: remove it and fall back below
      console.error(`[order] ${oid}: products not saved (${iErr.message}), using the request fallback`);
      await admin.from('orders').delete().eq('id', oid);
    } else {
      await saveFiles('order', oid);
      await log({ entityType: 'order', entityId: oid, action: 'order_placed', actorId: req.user.id, clientVisible: true, detail: { products: items.length, note: 'Order sent from the portal' } });
      let owner = null;
      try { owner = (await admin.from('orders').select('owner_id').eq('id', oid).maybeSingle()).data?.owner_id || null; } catch { /* before migration 0036 */ }
      await notify(ins.data.order_no, requestTitle(f.title, items), `${appUrl()}/admin/orders/${oid}`, owner);
      return res.redirect('/portal/orders?placed=1');
    }
  } else if (!/source|order_info|submitted_by|sku|unit|target_unit_price/.test(ins.error.message || '')) {
    return again(ins.error.message);   // a real problem, not the missing migration
  }

  // 2) migration 0043 not run yet: keep the old behaviour (a sourcing request marked as an order) so nothing is lost
  const mode = deliveryOf(f.delivery_mode), single = items.length === 1 ? items[0] : null;
  const head = {
    org_id: req.user.org_id, created_by: req.user.id,
    title: requestTitle(f.title, items), description: info.notes,
    quantity: single?.quantity ?? null, target_unit_price: single?.target_unit_price ?? null,
    target_currency: CURRENCY_OK.includes(f.target_currency) ? f.target_currency : 'USD',
    destination_country: String(f.destination_country || '').trim(), destination_city: String(f.destination_city || '').trim() || null,
    needed_by: f.needed_by || null, delivery_mode: mode,
  };
  let { data, error } = await admin.from('requests').insert({ ...head, kind: 'order', order_info: info }).select('id').single();
  if (error && /kind|order_info/.test(error.message || '')) {
    ({ data, error } = await admin.from('requests').insert({ ...head, title: `[Order] ${head.title}`.slice(0, 200), description: orderInfoText(info, mode) }).select('id').single());
  }
  if (error) return again(error.message);
  const { error: iErr } = await admin.from('request_items')
    .insert(items.map((it, i) => ({ request_id: data.id, position: i, name: it.name, sku: it.sku, description: it.description, quantity: it.quantity, unit: it.unit, target_unit_price: it.target_unit_price })));
  if (iErr) console.error(`[order] ${data.id}: products not saved: ${iErr.message}`);
  await saveFiles('request', data.id);
  await log({ entityType: 'request', entityId: data.id, action: 'created', actorId: req.user.id, clientVisible: true, detail: { products: items.length, note: 'Order sent from the portal' } });
  const { data: rq } = await admin.from('requests').select('id, ref, title, assigned_to').eq('id', data.id).single();
  if (rq) await notify(rq.ref, rq.title, `${appUrl()}/admin/sourcing/${rq.id}`, rq.assigned_to);
  res.redirect('/portal/orders?placed=1');
});

// ---- orders ----
// an order the client has just sent: still 'new' and without prices — the team is checking it
const isReview = o => o.status === 'new' && awaitingPrices(o);
r.get('/orders', async (req, res) => {
  const { data } = await req.db.from('orders').select(`${ORDER}, shipments(eta, status, tracking_no)`).order('created_at', { ascending: false });
  const { data: reqRows } = await req.db.from('requests').select(REQ).order('created_at', { ascending: false });
  const orderIds = await orderRequestIds(req.user.org_id, reqRows);
  // submitted orders that are not yet confirmed (accepted ones already exist as real orders)
  const pendingRaw = (reqRows || []).filter(x => orderIds.has(x.id) && x.status !== 'accepted')
    .map(x => ({ ...x, pending: true, order_no: x.ref, title: String(x.title || '').replace(/^\[Order\]\s*/, '') }));
  const all = [...pendingRaw, ...(data || [])];
  const groups = {
    all: () => true,
    pending: x => x.pending ? ['new', 'reviewing', 'quoted'].includes(x.status) : isReview(x),
    production: x => !x.pending && !isReview(x) && ['new', 'confirmed', 'deposit_paid', 'in_production', 'qc', 'packed'].includes(x.status),
    shipping: x => !x.pending && ['shipped', 'in_transit', 'customs'].includes(x.status),
    delivered: x => !x.pending && ['delivered', 'closed'].includes(x.status),
  };
  const tab = groups[req.query.tab] ? req.query.tab : 'all';
  const q = String(req.query.q || '').trim().toLowerCase();
  const list = all.filter(groups[tab]).filter(x => !q || `${x.order_no} ${x.title || ''}`.toLowerCase().includes(q));
  const counts = Object.fromEntries(Object.entries(groups).map(([k, f]) => [k, all.filter(f).length]));
  res.render('portal/orders', { title: 'My orders', orders: list.map(o => (o.pending ? o : { ...o, review: isReview(o) })), counts, tab, q, placed: !!req.query.placed });
});

r.get('/orders/:id', async (req, res) => {
  const { data: order } = await req.db.from('orders').select(`${ORDER}, order_items(${ITEM})`).eq('id', req.params.id).single();
  if (!order) return res.status(404).render('error', { title: 'Not found', message: 'Order not found.' });
  const [{ data: shipments }, { data: docs }, { data: events }, { data: packing }] = await Promise.all([
    req.db.from('shipments').select(SHIP).eq('order_id', order.id).order('created_at'),
    req.db.from('documents').select('*').in('entity_type', ['order', 'shipment']).order('created_at', { ascending: false }),
    req.db.from('activity_log').select('*').eq('entity_type', 'order').eq('entity_id', order.id).order('created_at', { ascending: false }),
    req.db.from('packing_lists').select('*').eq('order_id', order.id).order('position').order('carton_no'),
  ]);
  const shipIds = new Set((shipments || []).map(s => s.id));
  const documents = (docs || []).filter(d => (d.entity_type === 'order' && d.entity_id === order.id) || (d.entity_type === 'shipment' && shipIds.has(d.entity_id)));
  const { data: payments } = await admin.from('order_payments').select('*').eq('order_id', order.id).eq('org_id', req.user.org_id).order('created_at');
  const proofIds = new Set((payments || []).flatMap(x => x.proof_doc_ids || []));
  const open = order.payment_status === 'paid' ? null : nextInstalment(order.payment_schedule, order.amount_paid);
  // an order sent from the portal: show what the client sent, never prices or costs the team has not given yet
  let sent = null, orderRows = [];
  try {
    const { data: o2 } = await admin.from('orders').select('source, order_info').eq('id', order.id).eq('org_id', req.user.org_id).maybeSingle();
    if (o2?.source === 'portal') {
      sent = true; orderRows = orderInfoRows(o2.order_info);
      const { data: lines } = await admin.from('order_items').select('id, sku, unit, target_unit_price').eq('order_id', order.id);
      const by = new Map((lines || []).map(l => [l.id, l]));
      order.order_items = (order.order_items || []).map(i => ({ ...i, sku: by.get(i.id)?.sku || null, unit: by.get(i.id)?.unit || null, target_unit_price: by.get(i.id)?.target_unit_price ?? null }));
    }
  } catch { /* before migration 0043 */ }
  const review = !!sent && awaitingPrices(order);
  res.render('portal/order_detail', { title: order.order_no, review, fromPortal: !!sent, orderRows, order, shipments: shipments || [], documents: documents.filter(d => !proofIds.has(d.id)), events: events || [], packing: packing || [], payments: payments || [], proofDocs: documents.filter(d => proofIds.has(d.id)), open, msg: req.query.msg, err: req.query.err });
});

// the client reports a payment: amount, date, proof of payment (confirmed by Lumi Trade afterwards)
r.post('/orders/:id/payments', upload.array('proofs', 5), async (req, res) => {
  const { data: order } = await req.db.from('orders').select(ORDER).eq('id', req.params.id).single();
  if (!order) return res.status(404).render('error', { title: 'Not found', message: 'Order not found.' });
  const go = (text, k = 'err') => res.redirect(`/portal/orders/${order.id}?${k}=${encodeURIComponent(text)}#pay`);
  if (!(Number(order.amount_due) > 0)) return go('Payment details are not available yet — we will send the proforma invoice first.');
  const amount = Math.round(Number(String(req.body.amount || '').replace(',', '.')) * 100) / 100;
  if (!(amount > 0)) return go('Enter the amount you paid.');
  const left = Math.round((Number(order.amount_due) - Number(order.amount_paid)) * 100) / 100;
  if (amount > left + 0.005) return go(`The amount is more than what is still open (${left.toFixed(2)} ${order.currency}).`);
  const files = req.files || [];
  if (!files.length) return go('Attach the proof of payment (bank receipt, screenshot or PDF).');
  const paidOn = /^\d{4}-\d{2}-\d{2}$/.test(req.body.paid_on || '') ? req.body.paid_on : new Date().toISOString().slice(0, 10);
  const inst = nextInstalment(order.payment_schedule, order.amount_paid);
  const { data: pay, error } = await admin.from('order_payments').insert({
    order_id: order.id, org_id: req.user.org_id, amount, currency: order.currency, paid_on: paidOn, label: inst?.label || null,
    reference: String(req.body.reference || '').trim().slice(0, 120) || null, note: String(req.body.note || '').trim().slice(0, 1000) || null, created_by: req.user.id,
  }).select().single();
  if (error) return go(error.message);
  const ids = [];
  for (const file of files) {
    try {
      const doc = await uploadDocument({ file, entityType: 'order', entityId: order.id, kind: 'payment_proof', title: `Proof of payment ${order.order_no} · ${amount.toFixed(2)} ${order.currency}`, clientVisible: true, uploadedBy: req.user.id });
      ids.push(doc.id);
    } catch (e) { console.error(`[payment] ${pay.id}: upload ${file.originalname} failed: ${e.message}`); }
  }
  if (!ids.length) { await admin.from('order_payments').delete().eq('id', pay.id); return go('The proof could not be uploaded. Please try again.'); }
  await admin.from('order_payments').update({ proof_doc_ids: ids }).eq('id', pay.id);
  const now = await recalcOrder(order.id);
  await log({ entityType: 'order', entityId: order.id, action: 'payment_submitted', actorId: req.user.id, clientVisible: true, detail: { note: `${amount.toFixed(2)} ${order.currency}` } });
  try {
    const { data: rq } = order.request_id ? await admin.from('requests').select('id, ref, title, assigned_to').eq('id', order.request_id).single() : { data: null };
    const to = await staffEmails(rq || {});
    if (to.length) await sendEmail({ to, ...paymentSubmittedEmail({ order, amount, who: req.user.full_name || req.user.email, orgName: (await admin.from('organizations').select('name').eq('id', req.user.org_id).maybeSingle()).data?.name, status: now?.payment_status, url: `${appUrl()}/admin/orders/${order.id}` }) });
  } catch (e) { console.error(`[payment] email to staff failed: ${e.message}`); }
  go(now?.payment_status === 'paid' ? 'Payment submitted — thank you. The order is fully paid once we confirm it.' : 'Payment submitted — thank you. We will confirm it shortly.', 'msg');
});

r.get('/documents/:id/download', async (req, res) => {
  const { data: doc } = await req.db.from('documents').select('*').eq('id', req.params.id).single(); // RLS-checked
  if (!doc) return res.status(404).send('Not found');
  res.redirect(await signedUrl(doc.storage_path));
});

export default r;
