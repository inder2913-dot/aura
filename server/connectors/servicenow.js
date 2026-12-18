// ServiceNow: tickets (incidents + requested items), Walk-up and Virtual Agent.
import { config } from '../config.js';
import { clientCredentialsToken } from '../tokens.js';

const sn = config.servicenow;

export async function authHeader() {
  if (sn.authType === 'oauth') {
    const t = await clientCredentialsToken({
      key: 'servicenow',
      url: `${sn.instance}/oauth_token.do`,
      body: { grant_type: 'client_credentials', client_id: sn.clientId, client_secret: sn.clientSecret },
    });
    return `Bearer ${t}`;
  }
  return 'Basic ' + Buffer.from(`${sn.username}:${sn.password}`).toString('base64');
}

export async function snow(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${sn.instance}${path}`, {
    method,
    headers: { Authorization: await authHeader(), Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = undefined; }
    // httpStatus/body let callers turn known ServiceNow answers into friendly messages.
    throw Object.assign(new Error(`ServiceNow ${method} ${path.split('?')[0]} -> ${res.status}: ${text}`), { httpStatus: res.status, body });
  }
  return (await res.json()).result;
}

const q = (o) => new URLSearchParams({ sysparm_display_value: 'true', sysparm_exclude_reference_link: 'true', ...o });

const userCache = new Map();
export async function getCaller(user) {
  if (userCache.has(user.upn)) return userCache.get(user.upn);
  const r = await snow(
    `/api/now/table/sys_user?${q({
      sysparm_query: `email=${user.upn}^ORuser_name=${user.upn}`,
      sysparm_fields: 'sys_id,name,email',
      sysparm_limit: '1',
      sysparm_display_value: 'false',
    })}`,
  );
  if (!r[0]) {
    const e = new Error(`No ServiceNow user found for ${user.upn}. Check the Entra -> ServiceNow user sync.`);
    e.status = 404;
    throw e;
  }
  userCache.set(user.upn, r[0].sys_id);
  return r[0].sys_id;
}

const shape = (t, type) => ({
  id: t.sys_id,
  type,
  number: t.number,
  title: t.short_description || t.cat_item,
  description: t.description,
  state: t.state,
  priority: t.priority,
  assignedTo: t.assigned_to || null,
  group: t.assignment_group || null,
  opened: t.opened_at,
  updated: t.sys_updated_on,
});

export async function listTickets(user) {
  const caller = await getCaller(user);
  const fields = 'sys_id,number,short_description,description,state,priority,assigned_to,assignment_group,opened_at,sys_updated_on,cat_item';
  const [inc, ritm] = await Promise.all([
    snow(`/api/now/table/incident?${q({ sysparm_query: `caller_id=${caller}^ORDERBYDESCsys_updated_on`, sysparm_fields: fields, sysparm_limit: '50' })}`),
    snow(`/api/now/table/sc_req_item?${q({ sysparm_query: `requested_for=${caller}^ORDERBYDESCsys_updated_on`, sysparm_fields: fields, sysparm_limit: '50' })}`),
  ]);
  return [...inc.map((t) => shape(t, 'incident')), ...ritm.map((t) => shape(t, 'request'))].sort(
    (a, b) => new Date(b.updated) - new Date(a.updated),
  );
}

export async function getTicket(user, type, id) {
  const caller = await getCaller(user);
  const table = type === 'request' ? 'sc_req_item' : 'incident';
  const callerField = type === 'request' ? 'requested_for' : 'caller_id';
  const [t] = await snow(`/api/now/table/${table}?${q({ sysparm_query: `sys_id=${id}^${callerField}=${caller}`, sysparm_limit: '1' })}`);
  if (!t) {
    const e = new Error('Ticket not found');
    e.status = 404;
    throw e;
  }
  const journal = await snow(
    `/api/now/table/sys_journal_field?${q({ sysparm_query: `element_id=${id}^element=comments^ORDERBYsys_created_on`, sysparm_fields: 'value,sys_created_by,sys_created_on' })}`,
  );
  return {
    ...shape(t, type),
    resolved: t.resolved_at || null,
    closed: t.closed_at || null,
    comments: journal.map((j) => ({ text: j.value, by: j.sys_created_by, at: j.sys_created_on })),
  };
}

export async function createTicket(user, { title, description, urgency = '3', category = 'inquiry' }) {
  const caller = await getCaller(user);
  const t = await snow(`/api/now/table/incident?${q({})}`, {
    method: 'POST',
    body: { caller_id: caller, short_description: title, description, urgency, category, contact_type: 'self-service' },
  });
  return shape(t, 'incident');
}

export async function addComment(user, type, id, text) {
  await getTicket(user, type, id); // ownership check
  const table = type === 'request' ? 'sc_req_item' : 'incident';
  await snow(`/api/now/table/${table}/${id}`, { method: 'PATCH', body: { comments: text } });
  return { ok: true };
}

// ---- Approvals ----
// Things waiting for the user's decision: rows in sysapproval_approver where they are the
// approver (requested items, requests, changes, ...). Each row points at its record through
// source_table + document_id; Aura reads those records for the summary, who asked and the price.
const DOC_FIELDS = 'sys_id,number,short_description,description,requested_for,requested_by,opened_by,price,quantity,cat_item,start_date,end_date,risk,sys_created_on';
const KIND = { sc_req_item: 'Request item', sc_request: 'Request', change_request: 'Change', std_change_proposal: 'Standard change proposal', sc_task: 'Task' };
const val = (f) => (f && typeof f === 'object' ? f.value : f) || '';
const disp = (f) => (f && typeof f === 'object' ? f.display_value : f) || '';

async function approvalDocs(rows) {
  const byTable = {};
  for (const r of rows) {
    const t = val(r.source_table);
    const id = val(r.document_id) || val(r.sysapproval);
    if (t && id) (byTable[t] ||= new Set()).add(id);
  }
  const docs = {};
  await Promise.all(Object.entries(byTable).map(async ([table, ids]) => {
    try {
      const list = await snow(`/api/now/table/${table}?${q({ sysparm_query: `sys_idIN${[...ids].join(',')}`, sysparm_fields: DOC_FIELDS, sysparm_limit: String(ids.size) })}`);
      for (const d of list) docs[d.sys_id] = d;
    } catch { /* table not readable by the integration user: show the approval without details */ }
  }));
  return docs;
}

const shapeApproval = (r, docs) => {
  const table = val(r.source_table);
  const docId = val(r.document_id) || val(r.sysapproval);
  const d = docs[docId] || {};
  const price = d.price && !/^\$?0(\.0+)?$/.test(String(d.price).replace(/[^\d.$]/g, '')) ? d.price : null;
  return {
    id: val(r.sys_id),
    state: val(r.state),
    stateLabel: disp(r.state),
    number: d.number || disp(r.sysapproval),
    kind: KIND[table] || disp(r.source_table) || 'Record',
    table,
    title: d.short_description || d.cat_item || disp(r.sysapproval),
    description: d.description || '',
    requestedFor: d.requested_for || d.requested_by || d.opened_by || null,
    openedBy: d.opened_by || null,
    price,
    quantity: d.quantity && d.quantity !== '1' ? d.quantity : null,
    risk: d.risk || null,
    when: d.start_date ? { start: d.start_date, end: d.end_date || null } : null,
    asked: disp(r.sys_created_on),
    askedAt: val(r.sys_created_on),
    due: disp(r.due_date) || null,
    decidedAt: val(r.sys_updated_on),
    comments: disp(r.comments) || '',
  };
};

// view: 'pending' (waiting for you) or 'decided' (what you approved/rejected recently).
export async function listApprovals(user, { view = 'pending' } = {}) {
  const me = await getCaller(user);
  const query = view === 'decided'
    ? `approver=${me}^stateINapproved,rejected^ORDERBYDESCsys_updated_on`
    : `approver=${me}^state=requested^ORDERBYsys_created_on`;
  const rows = await snow(`/api/now/table/sysapproval_approver?${new URLSearchParams({
    sysparm_query: query,
    sysparm_fields: 'sys_id,state,sysapproval,source_table,document_id,sys_created_on,sys_updated_on,due_date,comments',
    sysparm_display_value: 'all',
    sysparm_exclude_reference_link: 'true',
    sysparm_limit: view === 'decided' ? '30' : '100',
  })}`);
  const docs = await approvalDocs(rows);
  return rows.map((r) => shapeApproval(r, docs));
}

export async function decideApproval(user, id, { action, comment }) {
  const me = await getCaller(user);
  const [r] = await snow(`/api/now/table/sysapproval_approver?${q({ sysparm_query: `sys_id=${id}^approver=${me}`, sysparm_fields: 'sys_id,state,sysapproval', sysparm_display_value: 'false', sysparm_limit: '1' })}`);
  if (!r) throw Object.assign(new Error('That approval is not assigned to you.'), { status: 404 });
  if (r.state !== 'requested') throw Object.assign(new Error('This has already been decided, by you or another approver.'), { status: 409 });
  const state = action === 'approve' ? 'approved' : 'rejected';
  const body = { state };
  if (comment) body.comments = comment;
  const done = await snow(`/api/now/table/sysapproval_approver/${id}?${q({ sysparm_fields: 'sys_id,state,sysapproval' })}`, { method: 'PATCH', body });
  return { ok: true, id, state, label: done.state, number: done.sysapproval };
}

// ---- Service catalog ("Request something") ----
// Uses the Service Catalog REST API (sn_sc): categories, items with their order-form
// variables, and order_now on the user's behalf (sysparm_requested_for).
// Catalog UI policies / client scripts don't run in Aura; items whose mandatory questions
// Aura can't show are marked portalOnly and open in the ServiceNow portal instead.
const ORDERABLE = new Set(['sc_cat_item', 'pc_software_cat_item', 'pc_hardware_cat_item']);
const KIND_OF = { pc_software_cat_item: 'Software', pc_hardware_cat_item: 'Hardware' };
const plain = (html = '') => String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|div|h\d)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\n{3,}/g, '\n\n').trim();
const priceOf = (p) => (p && !/^\$?0(\.0+)?$/.test(String(p).replace(/[^\d.$]/g, '')) ? p : null);
const portalUrl = (id) => `${sn.instance}${sn.portalPath}?id=sc_cat_item&sys_id=${id}`;

export async function catalogCategories() {
  const r = await snow(`/api/sn_sc/servicecatalog/catalogs/${sn.catalogId}/categories?${new URLSearchParams({ sysparm_top_level_only: 'true', sysparm_limit: '100' })}`);
  return r.filter((c) => Number(c.count) > 0).map((c) => ({ id: c.sys_id, title: c.title, description: plain(c.description), count: Number(c.count) }));
}

export async function catalogItems({ category, text, offset = 0 } = {}) {
  const p = { sysparm_catalog: sn.catalogId, sysparm_limit: '60', sysparm_offset: String(offset) };
  if (category) p.sysparm_category = category;
  if (text) p.sysparm_text = text;
  const r = await snow(`/api/sn_sc/servicecatalog/items?${new URLSearchParams(p)}`);
  return {
    items: r.filter((i) => ORDERABLE.has(i.sys_class_name)).map((i) => ({
      id: i.sys_id,
      name: i.name,
      description: plain(i.short_description),
      price: priceOf(i.price),
      category: i.category?.title || null,
      kind: KIND_OF[i.sys_class_name] || null,
    })),
    more: r.length === 60,
  };
}

// Variable types (sc variable "type" numbers) that Aura can draw.
const FIELD = { 1: 'yesno', 2: 'textarea', 3: 'radio', 4: 'radio', 5: 'select', 6: 'text', 7: 'checkbox', 9: 'date', 10: 'datetime', 16: 'text', 18: 'select', 22: 'radio', 23: 'textarea', 25: 'email', 26: 'url', 27: 'text' };
const HEADING = new Set([11, 19, 32]); // label, container start, rich text label
const IGNORE = new Set([12, 14, 15, 17, 20, 24, 31]); // break, macros, UI page, container end/split, requested for

function flatVars(vars = [], out = []) {
  for (const v of vars) {
    out.push(v);
    if (v.children?.length) flatVars(v.children, out);
  }
  return out;
}

export async function catalogItem(id) {
  const it = await snow(`/api/sn_sc/servicecatalog/items/${id}`);
  if (!it || !ORDERABLE.has(it.sys_class_name)) {
    throw Object.assign(new Error("This item can't be ordered from Aura."), { status: 404, portalUrl: it ? portalUrl(id) : null });
  }
  const fields = [];
  const blocked = [];
  for (const v of flatVars(it.variables)) {
    const type = Number(v.type);
    if (v.visible_standalone === false || IGNORE.has(type)) continue;
    if (HEADING.has(type)) {
      if (v.label && v.label.trim()) fields.push({ kind: 'heading', name: v.name || `h${fields.length}`, label: v.label });
      continue;
    }
    const kind = FIELD[type];
    const choices = (v.choices || []).map((c) => ({ value: c.value, label: c.label, price: priceOf(c.price) }));
    if (!kind || (['select', 'radio'].includes(kind) && !choices.length && type !== 1)) {
      if (v.mandatory) blocked.push(v.label || v.name);
      continue;
    }
    fields.push({
      kind,
      name: v.name,
      label: v.label || v.name,
      help: plain(v.help_text || v.instructions || ''),
      mandatory: !!v.mandatory,
      readOnly: !!v.read_only,
      value: v.value ?? '',
      choices: kind === 'yesno' ? [{ value: 'Yes', label: 'Yes' }, { value: 'No', label: 'No' }] : choices,
    });
  }
  return {
    id: it.sys_id,
    name: it.name,
    summary: plain(it.short_description),
    description: plain(it.description),
    price: priceOf(it.price),
    recurring: priceOf(it.recurring_price) ? `${it.recurring_price} ${it.recurring_frequency || ''}`.trim() : null,
    category: it.category?.title || null,
    kind: KIND_OF[it.sys_class_name] || null,
    showQuantity: !!it.show_quantity,
    fields,
    portalOnly: blocked.length > 0 || !!it.mandatory_attachment,
    portalReason: it.mandatory_attachment ? 'This request needs an attachment.' : blocked.length ? `This request asks for ${blocked.slice(0, 3).join(', ')}, which Aura can't show yet.` : null,
    portalUrl: portalUrl(it.sys_id),
  };
}

export async function orderItem(user, id, { quantity = 1, variables = {} }) {
  const item = await catalogItem(id);
  if (item.portalOnly) throw Object.assign(new Error(`${item.portalReason} Please request it in the ServiceNow portal.`), { status: 400 });
  const vars = {};
  const missing = [];
  for (const f of item.fields) {
    if (f.kind === 'heading') continue;
    let v = variables[f.name];
    if (f.kind === 'checkbox') v = v === true || v === 'true' ? 'true' : 'false';
    v = v == null ? '' : String(v).slice(0, 4000);
    if (f.kind === 'datetime' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v)) v = `${v.replace('T', ' ')}:00`; // browser -> ServiceNow format
    if (f.mandatory && !v) missing.push(f.label);
    if (['select', 'radio', 'yesno'].includes(f.kind) && v && !f.choices.some((c) => c.value === v)) {
      throw Object.assign(new Error(`"${v}" isn't an option for ${f.label}.`), { status: 400 });
    }
    if (v !== '') vars[f.name] = v;
  }
  if (missing.length) throw Object.assign(new Error(`Please fill in: ${missing.join(', ')}`), { status: 400 });
  const caller = await getCaller(user);
  const q = Math.min(Math.max(parseInt(quantity, 10) || 1, 1), item.showQuantity ? 20 : 1);
  const r = await snow(`/api/sn_sc/servicecatalog/items/${id}/order_now`, {
    method: 'POST',
    body: { sysparm_quantity: String(q), sysparm_requested_for: caller, variables: vars },
  });
  // The order returns the request (REQ); the item the user follows in My tickets is its RITM.
  const reqId = r.request_id || r.sys_id;
  let ritm = null;
  try {
    [ritm] = await snow(`/api/now/table/sc_req_item?${new URLSearchParams({ sysparm_query: `request=${reqId}`, sysparm_fields: 'sys_id,number', sysparm_limit: '1' })}`);
  } catch { /* the request still went through */ }
  return { ok: true, request: r.request_number || r.number, requestId: reqId, item: item.name, ritm: ritm ? { id: ritm.sys_id, number: ritm.number } : null };
}

// ---- Walk-up Experience ----
// Locations are read with the Table API. ServiceNow ships no public REST API for
// check-in, so check-in goes to a Scripted REST API you create (see the guide),
// or, if none is configured, opens the Walk-up portal for that location.
export async function walkupLocations() {
  const r = await snow(
    `/api/now/table/${sn.walkupLocationTable}?${q({ sysparm_query: 'active=true', sysparm_limit: '50' })}`,
  );
  return r.map((l) => ({
    id: l.sys_id,
    name: l.name || l.location,
    location: l.location,
    hours: l.schedule || '',
    portalUrl: `${sn.instance}${sn.walkupPortalPath}`,
  }));
}

// The Scripted REST API (SN_WALKUP_CHECKIN_PATH, e.g. /api/hete/aura_walkup/checkin) also has
// GET .../status?user= and POST .../cancel. Its 4xx answers carry { error, code, current }:
// those are passed to the user as-is (e.g. "You are already checked in at London Tech lounge").
const walkupBase = () => sn.walkupCheckinPath.replace(/\/checkin\/?$/, '');
function walkupError(e) {
  const r = e.body?.result || e.body || {};
  if (e.httpStatus && e.httpStatus < 500 && r.error) {
    return Object.assign(new Error(r.error), { status: e.httpStatus, code: r.code, current: r.current || null });
  }
  return e;
}

export async function walkupCurrent(user) {
  if (!sn.walkupCheckinPath) return { supported: false, current: null };
  const caller = await getCaller(user);
  try {
    const r = await snow(`${walkupBase()}/status?user=${encodeURIComponent(caller)}`);
    return { supported: true, current: r?.current || null };
  } catch (e) { throw walkupError(e); }
}

export async function walkupCheckin(user, { locationId, reason }) {
  if (!sn.walkupCheckinPath) {
    return { ok: true, mode: 'portal', launchUrl: `${sn.instance}${sn.walkupPortalPath}` };
  }
  const caller = await getCaller(user);
  try {
    const r = await snow(sn.walkupCheckinPath, { method: 'POST', body: { location: locationId, reason, user: caller } });
    return { ok: true, mode: 'api', ...r };
  } catch (e) { throw walkupError(e); }
}

export async function walkupCancel(user) {
  if (!sn.walkupCheckinPath) {
    throw Object.assign(new Error('Cancelling a visit is not set up in Aura yet.'), { status: 501 });
  }
  const caller = await getCaller(user);
  try {
    const r = await snow(`${walkupBase()}/cancel`, { method: 'POST', body: { user: caller } });
    return { ok: true, cancelled: r?.cancelled || 0, current: r?.current || null };
  } catch (e) { throw walkupError(e); }
}

export const chatConfig = () => ({ embedUrl: `${sn.instance}${sn.vaEmbedPath}` });
