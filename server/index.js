import express from 'express';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { config, live } from './config.js';
import { requireUser } from './auth.js';
import * as graph from './connectors/graph.js';
import * as intune from './connectors/intune.js';
import * as snow from './connectors/servicenow.js';
import * as nexthink from './connectors/nexthink.js';
import * as rescue from './connectors/rescue.js';
import { checkConnections } from './status.js';
import * as activity from './activity.js';
import * as wellbeing from './wellbeing.js';
import * as callingCard from './callingcard.js';
import * as knowledge from './connectors/knowledge.js';
import * as major from './connectors/majorincidents.js';
import * as onedrive from './connectors/onedrive.js';
import * as screentime from './screentime.js';

const app = express();
app.use(express.json({ limit: '100kb' }));
app.disable('x-powered-by');

const wrap = (fn) => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (e) {
    if (!e.notConnected) console.error(`[${req.method} ${req.path}]`, e.message);
    res.status(e.status || 502).json({ error: e.status ? e.message : 'The service behind this feature returned an error.', notConnected: e.notConnected, detail: e.message, code: e.code, current: e.current });
  }
};
const str = (v, max = 4000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Public runtime config for the SPA (no secrets).
// Each system shows "live" only after a real API call to it has succeeded
// (re-checked at most every 30 seconds). Reasons are short and contain no secrets.
app.get('/api/config', async (req, res) => {
  const status = await checkConnections();
  res.json({
    authMode: live.entra ? 'entra' : 'demo',
    tenantId: config.entra.tenantId,
    clientId: config.entra.clientId,
    scope: config.entra.clientId ? `api://${config.entra.clientId}/access_as_user` : null,
    integrations: Object.fromEntries(Object.entries(status).map(([k, v]) => [k, v.state])),
    integrationReasons: Object.fromEntries(Object.entries(status).filter(([, v]) => v.reason).map(([k, v]) => [k, v.reason])),
    chat: live.servicenow ? snow.chatConfig() : { embedUrl: null },
    // Browser on the same PC as the Aura API (local/lab run). Hosted (Render etc.) = false, so
    // features that read the machine Aura runs on (Digital well-being) are hidden.
    local: isLocal(req),
  });
});
// Health check for the host (Render): no sign-in, no calls to other systems.
app.get('/healthz', (req, res) => res.json({ ok: true }));

const api = express.Router();
api.use(requireUser);

// When a system isn't configured, say so. Never show made-up data.
const LABEL = { graph: 'Microsoft Entra ID / Intune', servicenow: 'ServiceNow', nexthink: 'Nexthink', rescue: 'GoTo Rescue' };
const need = (sys, req) => {
  // Without Entra sign-in we don't know who the user is, so nothing per-user can be shown.
  const missing = req.user.demo ? 'Microsoft Entra ID' : !live[sys] ? LABEL[sys] : null;
  if (missing) throw Object.assign(new Error(`${missing} is not connected yet`), { status: 503, notConnected: missing });
};

// ---- Entra profile ----
api.get('/me', wrap((req) => (need('graph', req), graph.getUserProfile(req.user.oid))));
api.get('/me/details', wrap((req) => (need('graph', req), graph.getUserDetails(req.user.oid))));
api.get('/me/photo', async (req, res) => {
  if (!live.graph || req.user.demo) return res.status(404).end();
  const p = await graph.getUserPhoto(req.user.oid).catch(() => null);
  if (!p) return res.status(404).end();
  res.type(p.type).set('Cache-Control', 'private, max-age=3600').send(p.data);
});

// ---- Intune ----
// Which of the user's devices they are using right now:
// 1) the Entra device ID in their sign-in token (Edge/Chrome on an Entra-joined or registered PC), or
// 2) when the browser runs on the same machine as the Aura API (local/lab setup), that machine's name.
const isLoopback = (a = '') => /^(::1$|127\.|::ffff:127\.)/.test(a);
// True only when the browser itself is on this machine. A tunnel (Dev Tunnels, a reverse proxy)
// also connects from 127.0.0.1, but it says where the visitor really came from in X-Forwarded-*;
// those visitors are on another device, so device-local features must not answer for this PC.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
function isLocal(req) {
  if (!isLoopback(req.socket?.remoteAddress)) return false;
  const fwdHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const fwdFor = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (fwdHost && !LOCAL_HOST.test(fwdHost)) return false;
  if (fwdFor && !isLoopback(fwdFor)) return false;
  return true;
}
function markCurrent(req, list) {
  const tokenId = String(req.user.deviceId || '').toLowerCase();
  const host = isLocal(req) ? os.hostname().toLowerCase() : '';
  return list.map((d) => {
    const how = tokenId && String(d.entraDeviceId || '').toLowerCase() === tokenId ? 'sign-in' : host && String(d.name || '').toLowerCase() === host ? 'local' : null;
    return { ...d, current: !!how, currentHow: how };
  });
}
// A re-enrolled PC leaves its old Intune record behind until it is cleaned up, so the same machine shows
// twice. Keep one card per physical device (same serial number): the record that checked in most recently.
// Placeholder serials that many machines share are not used for matching.
const PLACEHOLDER_SERIAL = /^(|0+|none|n\/a|default string|systemserialnumber|system serial number|to be filled by o\.e\.m\.?|123456789)$/i;
function dedupeDevices(list) {
  const best = new Map();
  for (const d of list) {
    const serial = String(d.serial || '').trim();
    const key = PLACEHOLDER_SERIAL.test(serial) ? `id:${d.id}` : `sn:${serial.toLowerCase()}`;
    const cur = best.get(key);
    if (!cur || new Date(d.lastSync || 0) > new Date(cur.lastSync || 0)) best.set(key, d);
  }
  return list.filter((d) => [...best.values()].includes(d));
}
api.get('/devices', wrap(async (req) => (need('graph', req), markCurrent(req, dedupeDevices(await intune.getDevices(req.user))))));
api.post('/devices/:id/sync', wrap((req) => {
  need('graph', req);
  const name = str(req.body?.deviceName, 64) || null; // label only; ownership is checked by syncDevice
  return activity.track(
    req.user,
    { type: 'device_sync', title: 'Synced my device with Intune', device: { id: req.params.id, name }, meta: { deviceId: req.params.id } },
    () => intune.syncDevice(req.user, req.params.id),
    () => ({ status: 'in_progress', statusText: 'Waiting for your device to check in' }),
  );
}));
api.get('/apps', wrap(async (req) => {
  need('graph', req);
  const deviceId = str(req.query.deviceId, 64) || null;
  const apps = await intune.getEligibleApps(req.user, deviceId);
  if (!deviceId) return apps;
  // Intune's install report and the device inventory lag behind a real install by minutes to a
  // day. Until they catch up, Aura's own record of an install the user started (last 24 h) says
  // more than "not installed": show it as installing, or installed once that record is settled.
  const mine = activity.listFor(req.user, { types: ['app_install', 'app_uninstall'], device: deviceId }); // newest first
  const fresh = (e) => Date.now() - Date.parse(e.createdAt) < 24 * 3600_000;
  for (const a of apps) {
    const latest = mine.find((x) => x.meta?.appId === a.id && x.meta?.mode === 'push');
    // Uninstall is offered for any installed app Aura can remove (it has an Aura uninstall group and
    // no other Required assignment would reinstall it), whoever installed it. It no longer depends on
    // Aura's own install record, which is lost whenever the host restarts.
    a.canUninstall = !!a.uninstallable && ['installed', 'update'].includes(a.status);
    if (['installed', 'update'].includes(a.status) || latest) {
      console.log(`[apps] uninstall check ${a.name}: offered=${a.canUninstall} | intune=${a._why} | aura record=${latest ? `${latest.type} ${latest.status} ${latest.createdAt}` : 'none'} | card=${a.status}`);
    }
    delete a.uninstallable; delete a._why;
    if (!latest || !fresh(latest)) continue;
    if (latest.type === 'app_uninstall') {
      if (latest.status === 'in_progress' && ['installed', 'update', 'installing', 'uninstalling'].includes(a.status)) { a.status = 'uninstalling'; a.removeRequestedAt = latest.createdAt; }
      else if (latest.status === 'succeeded' && a.status !== 'installing') { a.status = 'notInstalled'; a.installedVersion = null; }
      continue;
    }
    if (!['notInstalled', 'failed'].includes(a.status)) continue;
    if (a.status === 'failed' && latest.status === 'failed') continue; // the failure is the newer news
    if (latest.status === 'succeeded') { a.status = 'installed'; a.installedVersion ||= null; }
    else if (latest.status === 'in_progress') { a.status = 'installing'; delete a.error; }
  }
  return apps;
}));
api.post('/apps/:id/uninstall', wrap((req) => {
  need('graph', req);
  const appId = str(req.params.id, 64);
  const deviceId = str(req.body.deviceId, 64);
  const appName = str(req.body.name, 120) || 'an app';
  // Any app with an Aura uninstall group can be removed, whoever installed it. intune.uninstallApp
  // refuses apps without that group and devices the signed-in user doesn't own.
  return activity.track(
    req.user,
    { type: 'app_uninstall', title: `Removed ${appName}`, device: deviceId ? { id: deviceId, name: str(req.body.deviceName, 64) || null } : null, meta: { appId, deviceId, appName, mode: 'push' } },
    () => intune.uninstallApp(req.user, appId, deviceId),
    () => ({ status: 'in_progress', statusText: 'Removing…' }),
  );
}));
api.post('/apps/:id/install', wrap((req) => {
  need('graph', req);
  const appId = str(req.params.id, 64);
  const deviceId = str(req.body.deviceId, 64);
  const appName = str(req.body.name, 120) || 'an app';
  return activity.track(
    req.user,
    { type: 'app_install', title: `Installed ${appName}`, device: deviceId ? { id: deviceId, name: str(req.body.deviceName, 64) || null } : null, meta: { appId, deviceId, appName } },
    () => intune.installApp(req.user, appId, deviceId),
    (r) => (r.mode === 'push'
      ? { status: 'in_progress', statusText: 'Installing…', meta: { appId, deviceId, appName, mode: 'push' } }
      : { status: 'succeeded', statusText: 'Opened Company Portal', meta: { appId, deviceId, appName, mode: 'companyPortal' } }),
  );
}));
api.get('/devices/:id/health', wrap((req) => (need('graph', req), intune.getDeviceHealth(req.user, req.params.id))));
api.get('/devices/:id/remediations', wrap((req) => (need('graph', req), intune.getRemediations(req.user, req.params.id))));
api.post('/devices/:id/remediations/:scriptId/run', wrap(async (req) => {
  need('graph', req);
  const { id, scriptId } = req.params;
  const fixName = str(req.body?.name, 120) || 'Self-heal fix';
  const deviceName = str(req.body?.deviceName, 64) || null;
  return activity.track(
    req.user,
    { type: 'intune_fix', title: `Ran fix: ${fixName}`, device: { id, name: deviceName }, ref: { system: 'intune', id: scriptId }, meta: { deviceId: id, scriptId, via: 'Intune' } },
    () => intune.runRemediation(req.user, id, scriptId),
    () => ({ status: 'in_progress', statusText: 'Waiting for your device to run it' }),
  );
}));

// ---- Nexthink ----
const assertMyDevice = async (req, name) => {
  if (live.graph && !req.user.demo) {
    const mine = await intune.getDevices(req.user);
    if (!mine.some((d) => d.name === name)) throw Object.assign(new Error('That device is not assigned to you'), { status: 403 });
  }
};
api.get('/health/:deviceName', wrap(async (req) => {
  need('nexthink', req);
  await assertMyDevice(req, req.params.deviceName);
  return nexthink.deviceHealth(req.params.deviceName, { fresh: req.query.fresh === '1' });
}));
api.get('/health-actions', wrap(async (req) => (need('nexthink', req), nexthink.remoteActionCatalog())));
api.get('/health/:deviceName/actions/:requestId', wrap(async (req) => {
  need('nexthink', req);
  await assertMyDevice(req, req.params.deviceName);
  const r = await nexthink.remoteActionResult(str(req.params.requestId, 100));
  if (r.device && r.device !== req.params.deviceName) throw Object.assign(new Error('That fix was not run on this device'), { status: 403 });
  return r;
}));
api.post('/health/:deviceName/actions', wrap(async (req) => {
  need('nexthink', req);
  await assertMyDevice(req, req.params.deviceName);
  const h = await nexthink.deviceHealth(req.params.deviceName);
  if (!h.collectorUid) throw Object.assign(new Error('Device not found in Nexthink'), { status: 404 });
  const actionId = str(req.body.actionId, 100);
  const action = (await nexthink.remoteActionCatalog()).find((a) => a.id.replace(/^#/, '') === actionId.replace(/^#/, ''));
  return activity.track(
    req.user,
    { type: 'nexthink_fix', title: `Ran fix: ${action?.name || actionId}`, device: { name: req.params.deviceName }, meta: { actionId, via: 'Nexthink' } },
    () => nexthink.runRemoteAction(h.collectorUid, actionId),
    (r) => ({ status: 'in_progress', statusText: 'Running on your device', ref: { system: 'nexthink', id: r.requestId } }),
  );
}));

// ---- Knowledge (ServiceNow KB) ----
api.get('/kb', wrap((req) => (need('servicenow', req), knowledge.overview())));
api.get('/kb/search', wrap((req) => (need('servicenow', req), knowledge.search({ text: str(req.query.q, 100), category: str(req.query.category, 32), faq: req.query.faq === '1' }))));
api.get('/kb/articles/:id', wrap((req) => (need('servicenow', req), knowledge.article(req.user, str(req.params.id, 40)))));
api.post('/kb/articles/:id/feedback', wrap((req) => (need('servicenow', req), knowledge.feedback(req.user, str(req.params.id, 40), { helpful: req.body?.helpful === true, comment: str(req.body?.comment, 1000) }))));
api.get('/kb/attachments/:id', async (req, res) => {
  if (!live.servicenow || req.user.demo) return res.status(404).end();
  try {
    const a = await knowledge.attachment(str(req.params.id, 40));
    res.type(a.type).set('Cache-Control', 'private, max-age=3600').set('X-Content-Type-Options', 'nosniff').send(a.data);
  } catch { res.status(404).end(); }
});

// ---- Major incidents (ServiceNow) ----
api.get('/major-incidents', wrap((req) => (need('servicenow', req), major.list(req.user))));
api.post('/major-incidents/:id/affected', wrap((req) => (need('servicenow', req), major.reportAffected(req.user, str(req.params.id, 40), { note: str(req.body?.note, 2000) }))));

// ---- OneDrive (as the signed-in user) ----
api.get('/files/drive', wrap((req) => (need('graph', req), onedrive.drive(req.user))));
api.get('/files/folder', wrap((req) => (need('graph', req), onedrive.folder(req.user, str(req.query.path, 2000)))));
api.get('/files/search', wrap((req) => (need('graph', req), onedrive.search(req.user, str(req.query.q, 100)))));
api.get('/files/recent', wrap((req) => (need('graph', req), onedrive.recent(req.user))));
api.get('/files/items/:id/download', wrap((req) => (need('graph', req), onedrive.download(req.user, str(req.params.id, 200)))));

// ---- ServiceNow tickets ----
api.get('/tickets', wrap((req) => (need('servicenow', req), snow.listTickets(req.user))));
api.get('/tickets/:type/:id', wrap((req) => (need('servicenow', req), snow.getTicket(req.user, req.params.type, req.params.id))));
api.post('/tickets', wrap((req) => {
  need('servicenow', req);
  const body = { title: str(req.body.title, 160), description: str(req.body.description), urgency: ['1', '2', '3'].includes(req.body.urgency) ? req.body.urgency : '3', category: str(req.body.category, 40) || 'inquiry' };
  if (!body.title) throw Object.assign(new Error('Please add a short summary'), { status: 400 });
  return activity.track(
    req.user,
    { type: 'ticket', title: `Reported an issue: ${body.title}` },
    () => snow.createTicket(req.user, body),
    (t) => ({ status: 'in_progress', statusText: t.state || 'New', ref: { system: 'servicenow', id: t.id, number: t.number, kind: t.type }, meta: { table: 'incident', sysId: t.id } }),
  );
}));
api.post('/tickets/:type/:id/comments', wrap((req) => {
  need('servicenow', req);
  const text = str(req.body.text);
  if (!text) throw Object.assign(new Error('Comment is empty'), { status: 400 });
  const number = str(req.body.number, 40) || null; // label only
  return activity.track(
    req.user,
    { type: 'ticket_comment', title: `Added a comment${number ? ` to ${number}` : ' to a ticket'}`, ref: { system: 'servicenow', id: req.params.id, number, kind: req.params.type }, meta: { preview: text.slice(0, 140) } },
    () => snow.addComment(req.user, req.params.type, req.params.id, text),
    () => ({ status: 'succeeded', statusText: 'Comment added', result: text.length > 140 ? `${text.slice(0, 140)}…` : text }),
  );
}));

// ---- ServiceNow service catalog ("Request something") ----
api.get('/catalog/categories', wrap((req) => (need('servicenow', req), snow.catalogCategories())));
api.get('/catalog/items', wrap((req) => (need('servicenow', req), snow.catalogItems({ category: str(req.query.category, 40), text: str(req.query.q, 100), offset: Number(req.query.offset) || 0 }))));
api.get('/catalog/items/:id', wrap((req) => (need('servicenow', req), snow.catalogItem(str(req.params.id, 40)))));
api.post('/catalog/items/:id/order', wrap((req) => {
  need('servicenow', req);
  const name = str(req.body.name, 120) || 'a catalog item';
  const variables = req.body.variables && typeof req.body.variables === 'object' ? req.body.variables : {};
  return activity.track(
    req.user,
    { type: 'catalog_request', title: `Requested ${name}`, meta: { itemId: req.params.id } },
    () => snow.orderItem(req.user, str(req.params.id, 40), { quantity: req.body.quantity, variables }),
    (r) => ({ status: 'succeeded', statusText: 'Request submitted', ref: { system: 'servicenow', id: r.ritm?.id || r.requestId, number: r.ritm?.number || r.request, kind: 'request' }, result: r.request ? `Request ${r.request}${r.ritm ? ` · item ${r.ritm.number}` : ''}` : null }),
  );
}));

// ---- ServiceNow approvals (manager / supervisor) ----
api.get('/approvals', wrap((req) => (need('servicenow', req), snow.listApprovals(req.user, { view: req.query.view === 'decided' ? 'decided' : 'pending' }))));
api.post('/approvals/:id', wrap((req) => {
  need('servicenow', req);
  const action = req.body.action === 'approve' ? 'approve' : req.body.action === 'reject' ? 'reject' : null;
  if (!action) throw Object.assign(new Error('Choose approve or reject'), { status: 400 });
  const comment = str(req.body.comment, 2000);
  if (action === 'reject' && !comment) throw Object.assign(new Error('Please say why you are rejecting it, so the requester knows what to change.'), { status: 400 });
  const number = str(req.body.number, 40) || null;
  return activity.track(
    req.user,
    { type: 'approval', title: `${action === 'approve' ? 'Approved' : 'Rejected'} ${number || 'a request'}`, ref: { system: 'servicenow', id: req.params.id, number }, meta: { action, comment: comment.slice(0, 140) } },
    () => snow.decideApproval(req.user, str(req.params.id, 40), { action, comment }),
    (r) => ({ status: 'succeeded', statusText: r.state === 'approved' ? 'Approved' : 'Rejected', result: comment || null }),
  );
}));

// ---- ServiceNow Walk-up ----
api.get('/walkup/locations', wrap((req) => (need('servicenow', req), snow.walkupLocations())));
api.get('/walkup/current', wrap((req) => (need('servicenow', req), snow.walkupCurrent(req.user))));
api.post('/walkup/cancel', wrap(async (req) => {
  need('servicenow', req);
  const before = (await snow.walkupCurrent(req.user).catch(() => null))?.current || null;
  return activity.track(
    req.user,
    { type: 'walkup_cancel', title: `Cancelled tech bar visit${before?.location ? ` at ${before.location}` : ''}`, ref: before?.number ? { system: 'servicenow', number: before.number } : null },
    () => snow.walkupCancel(req.user),
    (r) => {
      if (before?.number) activity.markUser(req.user, 'walkup_checkin', { number: before.number }, { cancelledByUser: true });
      return r.cancelled ? { status: 'succeeded', statusText: 'Visit cancelled' } : { status: 'succeeded', statusText: 'Nothing to cancel', result: 'You had no visit waiting.' };
    },
  );
}));
api.post('/walkup/checkin', wrap(async (req) => {
  need('servicenow', req);
  const locationId = str(req.body.locationId, 64);
  const reason = str(req.body.reason, 300);
  const loc = str(req.body.locationName, 120) || 'the tech bar'; // label only
  return activity.track(
    req.user,
    { type: 'walkup_checkin', title: `Checked in at ${loc}`, meta: { locationId, reason } },
    () => snow.walkupCheckin(req.user, { locationId, reason }),
    (r) => {
      if (r.mode === 'portal') return { status: 'succeeded', statusText: 'Opened the Walk-up portal', result: 'Check-in was finished in the ServiceNow Walk-up portal.' };
      if (r.alreadyCheckedIn) return { discard: true }; // already logged when they first checked in
      const c = r.current || {};
      const number = c.number || r.number || null;
      return {
        status: 'in_progress',
        statusText: 'Waiting in the queue',
        title: `Checked in at ${c.location || loc}`,
        ref: number ? { system: 'servicenow', number } : null,
        meta: { number },
        result: reason ? `Reason: ${reason}` : null,
      };
    },
  );
}));

// ---- Digital well-being ----
// Screen-time data measured on the machine the Aura API runs on. Only served to a browser
// on that same machine: it describes whoever is using this PC, not the signed-in account.
// Hosted (Render): the same summary, built from Nexthink's record of activity on the user's own
// device (?device=<name>, checked against their Intune devices; ?tz=<getTimezoneOffset()>).
api.get('/wellbeing', wrap(async (req) => {
  if (isLocal(req)) {
    const st = wellbeing.status();
    if (!st.running && st.error) return { available: false, reason: st.error };
    return { ...wellbeing.summary(), source: 'device' };
  }
  need('nexthink', req);
  const name = str(req.query.device, 64);
  if (!name) throw Object.assign(new Error('Choose a device'), { status: 400 });
  await assertMyDevice(req, name);
  const tz = Math.max(-840, Math.min(840, Number(req.query.tz) || 0));
  return screentime.summary(name, tz);
}));

// ---- History (shown inside each tab) ----
// The user's own actions in Aura with their outcomes, filtered by type / device / record.
// Tech bar history also includes visits found in ServiceNow that weren't started here.
api.get('/history', wrap(async (req) => {
  if (req.user.demo) throw Object.assign(new Error('Microsoft Entra ID is not connected yet'), { status: 503, notConnected: 'Microsoft Entra ID' });
  const types = str(req.query.types, 200).split(',').map((t) => t.trim()).filter(Boolean);
  const filter = { types, device: str(req.query.device, 100) || undefined, ref: str(req.query.ref, 64) || undefined };
  await activity.refreshFor(req.user);
  const mine = activity.listFor(req.user, filter);
  const sn = live.servicenow && types.includes('walkup_checkin') && !filter.ref ? await activity.walkupsFromServiceNow(req.user) : { items: [], notes: [] };
  const items = [...mine, ...sn.items].sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  return { items, partial: sn.notes };
}));

// ---- Rescue ----
api.post('/remote-support', wrap((req) => {
  need('rescue', req);
  const issue = str(req.body.issue, 300);
  return activity.track(
    req.user,
    { type: 'remote_session', title: issue ? `Asked for remote help: ${issue.slice(0, 80)}` : 'Asked for remote help', meta: { via: 'GoTo Rescue', how: 'queue' } },
    () => rescue.startSession(req.user, { issue }),
    (s) => ({ status: 'succeeded', statusText: 'Support app sent', ref: s.pin ? { system: 'rescue', id: s.pin, number: `PIN ${s.pin}` } : null }),
  );
}));
// The installed Calling Card can only be started on the machine the Aura API runs on.
const callingCardHere = (req) => isLocal(req) && !!callingCard.locate();
api.get('/remote-support/calling-card', wrap((req) => {
  const here = isLocal(req);
  const exe = here ? callingCard.locate({ refresh: req.query.refresh === '1' }) : null;
  return { installed: !!exe, app: exe ? path.basename(path.dirname(exe)) : null, reason: here ? null : 'not_this_device' };
}));
// The user types the PIN an engineer gave them. With the Calling Card installed on this
// computer, Aura opens it with the PIN; otherwise it falls back to the one-time support app.
api.post('/remote-support/pin', wrap((req) => {
  need('rescue', req);
  const pin = String(req.body.pin || '').replace(/\D/g, '');
  if (!/^\d{6}$/.test(pin)) throw Object.assign(new Error('The PIN is the 6 digits your engineer gave you.'), { status: 400 });
  const useCard = req.body.via !== 'applet' && callingCardHere(req);
  return activity.track(
    req.user,
    { type: 'remote_session', title: 'Joined a session with an engineer\'s PIN', meta: { via: 'GoTo Rescue', how: 'pin', app: useCard ? 'calling_card' : 'applet' } },
    async () => (useCard ? { mode: 'callingcard', pin, ...(await callingCard.launchWithPin(pin)) } : rescue.joinWithPin(pin)),
    (r) => ({ status: 'succeeded', statusText: r.mode === 'callingcard' ? 'Opened the support app' : 'Support app sent', ref: { system: 'rescue', id: pin, number: `PIN ${pin}` } }),
  );
}));
api.get('/remote-support/session/:ref', wrap((req) => (need('rescue', req), rescue.sessionStatus(req.user, str(req.params.ref, 40)))));
// Intel EMA sessions are started by the engineer; Aura shows the user what to do
// and who to contact.
api.get('/remote-support/options', wrap(() => ({
  ema: live.ema ? { contact: config.ema.contact || null } : null,
})));

app.use('/api', api);

// Production: serve the built SPA.
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
app.use(express.static(dist));
app.get('/{*path}', (req, res) => res.sendFile(path.join(dist, 'index.html')));

app.listen(config.port, () => {
  console.log(`Hexaware Aura API on http://localhost:${config.port}`);
  checkConnections({ force: true, log: true });
  activity.startBackgroundChecks();
  wellbeing.start();
});
