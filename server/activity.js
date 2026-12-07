// My activity: a per-user log of what people do in Aura, with the outcome filled in
// from the system that did the work (ServiceNow, Intune, Nexthink).
//
// - Every action is written BEFORE the other system is called, then updated, so a
//   failed or timed-out call still shows up (as "Didn't go through").
// - A background check (every 2 minutes) follows open items until they reach a final
//   state. This matters because Intune keeps only the latest result per fix and
//   Nexthink keeps executions for 30 days: Aura stores the final result itself.
// - Users only ever see their own entries (keyed by their sign-in name).
// - Storage: data/activity.json (git-ignored), kept for 12 months. Fine for a lab;
//   swap this file's load/save for Azure Table or Cosmos DB in production.
//   The file lives OUTSIDE the project folder (default %LOCALAPPDATA%\\HexawareAura, or
//   AURA_DATA_DIR): writing inside the project made `node --watch` restart the API
//   mid-request, which showed up as "Request failed (502)".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { graph } from './connectors/graph.js';
import { installState } from './connectors/intune.js';
import * as snow from './connectors/servicenow.js';
import * as nexthink from './connectors/nexthink.js';

const DATA_DIR = process.env.AURA_DATA_DIR
  || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'HexawareAura');
const FILE = path.join(DATA_DIR, 'activity.json');
// Where earlier builds kept it (inside the project); read once and carried over.
const OLD_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'activity.json');
const KEEP_DAYS = 365;
const DAY = 86_400_000;
export const FINAL = new Set(['succeeded', 'failed', 'cancelled', 'expired']);

let entries = [];
let saveTimer = null;

function load() {
  const from = fs.existsSync(FILE) ? FILE : fs.existsSync(OLD_FILE) ? OLD_FILE : null;
  entries = [];
  if (from) {
    try {
      const raw = JSON.parse(fs.readFileSync(from, 'utf8'));
      entries = Array.isArray(raw.entries) ? raw.entries : [];
    } catch (e) {
      console.error(`[activity] could not read ${from}: ${e.message}`);
    }
  }
  prune();
  if (from === OLD_FILE) {
    save(); // carry the old file over to the new location
    console.log(`[activity] history moved to ${FILE} (the old data folder in the project can be deleted)`);
  }
}

function prune() {
  const cutoff = Date.now() - KEEP_DAYS * DAY;
  entries = entries.filter((e) => Date.parse(e.createdAt) >= cutoff);
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 1));
      fs.renameSync(tmp, FILE);
    } catch (e) {
      console.error(`[activity] could not save: ${e.message}`);
    }
  }, 300);
}

const now = () => new Date().toISOString();
const key = (user) => String(user?.upn || '').toLowerCase();
const clip = (s, n = 400) => (s == null ? null : String(s).replace(/\s+/g, ' ').trim().slice(0, n) || null);

// ---- Writing -----------------------------------------------------------------
export function start(user, { type, title, device = null, meta = {}, ref = null }) {
  if (!key(user)) return null; // demo mode: nobody to record for
  const e = {
    id: randomUUID(),
    upn: key(user),
    source: 'aura',
    type,
    title,
    device,
    ref,
    meta,
    status: 'requested',
    statusText: 'Sending…',
    result: null,
    createdAt: now(),
    updatedAt: now(),
    finalAt: null,
    checkedAt: null,
  };
  entries.push(e);
  save();
  return e;
}

export function update(id, patch = {}) {
  const e = entries.find((x) => x.id === id);
  if (!e) return null;
  const { final, meta, ...rest } = patch;
  Object.assign(e, rest, { updatedAt: now() });
  if (meta) e.meta = { ...e.meta, ...meta };
  if (FINAL.has(e.status) && final !== false) e.finalAt ||= now();
  else if (!FINAL.has(e.status) || final === false) e.finalAt = null;
  save();
  return e;
}

function remove(id) {
  entries = entries.filter((x) => x.id !== id);
  save();
}

const failText = (err) => clip(err?.status ? err.message : 'The system behind this feature returned an error.', 300);

// Records an action around `fn`. `after(result, entry)` returns the patch for success,
// or { discard: true } to drop the entry (e.g. nothing actually happened).
export async function track(user, info, fn, after = () => ({ status: 'succeeded', statusText: 'Done' })) {
  const e = start(user, info);
  try {
    const r = await fn(e);
    if (e) {
      const patch = (await after(r, e)) || {};
      if (patch.discard) remove(e.id);
      else update(e.id, patch);
    }
    return r;
  } catch (err) {
    if (e) update(e.id, { status: 'failed', statusText: "Didn't go through", result: failText(err) });
    throw err;
  }
}

// Marks earlier entries of this user (by type + meta match) - e.g. "you cancelled this visit".
export function markUser(user, type, match, patch) {
  for (const e of entries) {
    if (e.upn === key(user) && e.type === type && Object.entries(match).every(([k, v]) => e.meta?.[k] === v)) {
      update(e.id, { meta: patch });
    }
  }
}

// ---- Reading -----------------------------------------------------------------
const pub = (e) => {
  const { upn, checkedAt, ...rest } = e;
  return rest;
};

// Filters: types (array), device (Intune id or device name), ref (record id, e.g. a ticket sys_id).
export function listFor(user, { limit = 200, types, device, ref } = {}) {
  return entries
    .filter((e) => e.upn === key(user))
    .filter((e) => !types?.length || types.includes(e.type))
    .filter((e) => !device || e.device?.id === device || e.device?.name === device || e.meta?.deviceId === device)
    .filter((e) => !ref || e.ref?.id === ref)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, limit)
    .map(pub);
}

// ---- Outcome checks ----------------------------------------------------------
const older = (e, days) => Date.now() - Date.parse(e.createdAt) > days * DAY;
const newer = (iso, e) => iso && Date.parse(iso) > Date.parse(e.createdAt) - 60_000;
const snUtc = (t) => (t && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(t) ? `${t.replace(' ', 'T')}Z` : t || null);

// Flattens Nexthink outputs ({"EdgeClearedSettings":["Cache cleared","Cookies cleared"]}) to text.
function outputsText(o) {
  if (!o) return null;
  let v = o;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return clip(v); } }
  if (typeof v !== 'object') return clip(String(v));
  const parts = Object.values(v).flatMap((x) => (Array.isArray(x) ? x : [x])).filter((x) => x !== null && x !== '' && typeof x !== 'object');
  return parts.length ? clip(parts.join(', ')) : null;
}

const RESOLVE = {
  // ServiceNow incident / request: state comes back as display text (New, In Progress, Resolved, Closed, Canceled).
  async ticket(e) {
    const { table, sysId } = e.meta;
    if (!table || !sysId) return null;
    const qs = new URLSearchParams({ sysparm_fields: 'number,state,close_notes,sys_updated_on', sysparm_display_value: 'true', sysparm_exclude_reference_link: 'true' });
    const t = await snow.snow(`/api/now/table/${table}/${sysId}?${qs}`);
    const state = String(t?.state || '');
    const result = clip(t?.close_notes);
    if (/cancel/i.test(state)) return { status: 'cancelled', statusText: state, result };
    if (/closed/i.test(state)) return { status: 'succeeded', statusText: state, result };
    // Resolved can still be reopened: show it as done but keep following until Closed.
    if (/resolved/i.test(state)) return { status: 'succeeded', statusText: state, result, final: false };
    return { status: 'in_progress', statusText: state || 'Open' };
  },

  // ServiceNow Walk-up interaction.
  async walkup_checkin(e) {
    const number = e.ref?.number;
    if (!number) return null;
    const qs = new URLSearchParams({ sysparm_query: `number=${number}`, sysparm_fields: 'state,assigned_to,sys_updated_on', sysparm_display_value: 'all', sysparm_limit: '1' });
    const [it] = await snow.snow(`/api/now/table/interaction?${qs}`);
    if (!it) return null;
    const state = it.state?.value;
    const who = it.assigned_to?.display_value;
    if (state === 'closed_complete') return { status: 'succeeded', statusText: 'Visit completed', result: who ? `Helped by ${who}` : null };
    if (state === 'closed_abandoned') return e.meta?.cancelledByUser
      ? { status: 'cancelled', statusText: 'You cancelled this visit' }
      : { status: 'cancelled', statusText: 'Closed without a visit', result: 'The tech bar closed this check-in (for example, no-show).' };
    if (state === 'work_in_progress') return { status: 'in_progress', statusText: 'Being served', result: who ? `With ${who}` : null };
    if (state === 'on_hold') return { status: 'in_progress', statusText: 'On hold' };
    return { status: 'in_progress', statusText: 'Waiting in the queue' };
  },

  // Nexthink remote action, by the requestId the execute call returned.
  async nexthink_fix(e) {
    const requestId = e.ref?.id;
    if (!requestId) return null;
    const r = await nexthink.remoteActionResult(requestId);
    const s = String(r.status || 'pending').toLowerCase();
    const result = clip([r.details, outputsText(r.outputs)].filter(Boolean).join(' - ')) || null;
    if (s === 'success') return { status: 'succeeded', statusText: 'Fixed', result: outputsText(r.outputs) || r.details || null };
    if (/fail|error/.test(s)) return { status: 'failed', statusText: 'Failed on the device', result };
    if (s === 'expired') return { status: 'expired', statusText: 'Expired', result: result || 'The device did not come online in time.' };
    if (/cancel/.test(s)) return { status: 'cancelled', statusText: 'Cancelled', result };
    if (s === 'waiting_on_user') return { status: 'in_progress', statusText: 'Waiting for you: check your screen', result: 'Nexthink is asking you to confirm on your device (for example, to close the app first). Answer the message on your screen to continue.' };
    if (s === 'waiting_on_device') return { status: 'in_progress', statusText: 'Waiting for your device to come online' };
    if (s === 'pending' && older(e, 3)) return { status: 'expired', statusText: 'No result reported', result: 'Nexthink did not report a result for this fix.' };
    return { status: 'in_progress', statusText: 'Running on your device' };
  },

  // Intune remediation: Intune keeps only the latest state per fix, so look for one newer than the request.
  async intune_fix(e) {
    const { deviceId, scriptId } = e.meta;
    if (!deviceId || !scriptId) return null;
    const r = await graph(`/deviceManagement/managedDevices/${deviceId}/deviceHealthScriptStates`, { version: 'beta' });
    const s = (r.value || []).find((x) => x.policyId === scriptId);
    if (s && newer(s.lastStateUpdateDateTime, e)) {
      const det = s.detectionState;
      const rem = s.remediationState;
      const out = clip(s.postRemediationDetectionScriptOutput || s.remediationScriptErrorDetails || s.preRemediationDetectionScriptOutput || s.preRemediationDetectionScriptError);
      if (rem === 'success') return { status: 'succeeded', statusText: 'Fixed', result: out };
      if (rem === 'remediationFailed' || rem === 'scriptError' || det === 'scriptError') return { status: 'failed', statusText: 'The fix failed', result: clip(s.remediationScriptErrorDetails || s.preRemediationDetectionScriptError || out) };
      if (det === 'success') return { status: 'succeeded', statusText: 'No issue found', result: clip(s.preRemediationDetectionScriptOutput) || 'Nothing needed fixing.' };
      if (det === 'fail') return { status: 'in_progress', statusText: 'Issue found, fixing…', result: out };
    }
    if (older(e, 3)) return { status: 'expired', statusText: 'No result reported', result: 'Your device did not report a result. Make sure it is on and connected, then try again.' };
    return { status: 'in_progress', statusText: 'Waiting for your device to run it' };
  },

  // App install pushed through an install group: Intune reports the install state per user + device.
  async app_install(e) {
    const { appId, deviceId, mode } = e.meta || {};
    if (mode !== 'push' || !appId || !deviceId) return null;
    const rep = await installState(appId, deviceId);
    // The report can still show an older failure for a while: only trust it a few minutes after the request.
    const settled = Date.now() - Date.parse(e.createdAt) > 5 * 60_000;
    if (rep?.state === 'installed') return { status: 'succeeded', statusText: 'Installed', result: rep.unconfirmed ? "Installed. Intune couldn't confirm it afterwards (error 0x87D1041C), but the installer finished successfully." : rep.version ? `Version ${rep.version}` : null };
    if ((rep?.state === 'failed' || rep?.state === 'notApplicable') && settled) {
      return { status: 'failed', statusText: 'Install failed', result: rep.error ? `Intune: ${rep.error}` : 'Intune reported that the install failed on your device. Try again, or report an issue.' };
    }
    const state = rep?.state === 'pending' ? 'pendingInstall' : null;
    if (older(e, 3)) return { status: 'expired', statusText: 'No result reported', result: 'Intune has not reported the install. Make sure your device is on and connected.' };
    return { status: 'in_progress', statusText: state === 'pendingInstall' ? 'Installing…' : 'Waiting for your device' };
  },

  // App removal through the uninstall group: done once Intune reports it gone.
  async app_uninstall(e) {
    const { appId, deviceId } = e.meta || {};
    if (!appId || !deviceId) return null;
    const rep = await installState(appId, deviceId);
    const settled = Date.now() - Date.parse(e.createdAt) > 3 * 60_000;
    if (settled && rep?.state === 'notInstalled') return { status: 'succeeded', statusText: 'Removed' };
    if (settled && rep?.state === 'uninstallFailed') return { status: 'failed', statusText: 'Removal failed', result: rep.error ? `Intune: ${rep.error}` : null };
    if (older(e, 3)) return { status: 'expired', statusText: 'No result reported', result: 'Intune has not reported the removal. Make sure your device is on and connected.' };
    return { status: 'in_progress', statusText: 'Removing…' };
  },

  // Intune "Sync now": done once the device's last check-in is after the request.
  async device_sync(e) {
    const { deviceId } = e.meta;
    if (!deviceId) return null;
    const d = await graph(`/deviceManagement/managedDevices/${deviceId}?$select=deviceName,lastSyncDateTime`);
    const patch = !e.device?.name && d.deviceName ? { device: { ...(e.device || {}), id: deviceId, name: d.deviceName } } : {};
    if (newer(d.lastSyncDateTime, e)) return { ...patch, status: 'succeeded', statusText: 'Device checked in', result: `Checked in with Intune at ${new Date(d.lastSyncDateTime).toUTCString()}` };
    if (older(e, 1)) return { ...patch, status: 'expired', statusText: 'Device has not checked in', result: 'Your device did not check in within a day. Make sure it is on and connected.' };
    return { ...patch, status: 'in_progress', statusText: 'Waiting for your device to check in' };
  },
};

async function check(e) {
  const fn = RESOLVE[e.type];
  if (!fn || e.finalAt) return;
  e.checkedAt = Date.now();
  try {
    const patch = await fn(e);
    if (patch) update(e.id, patch);
  } catch (err) {
    console.error(`[activity] checking ${e.type} ${e.id}: ${err.message}`);
  }
}

const isOpen = (e) => !e.finalAt && RESOLVE[e.type] && !older(e, 90);

// Checks this user's open items (at most once a minute each), with a time limit.
export async function refreshFor(user, { waitMs = 4000 } = {}) {
  const mine = entries.filter((e) => e.upn === key(user) && isOpen(e) && (!e.checkedAt || Date.now() - e.checkedAt > 60_000));
  if (!mine.length) return;
  await Promise.race([Promise.all(mine.slice(0, 20).map(check)), new Promise((r) => setTimeout(r, waitMs))]);
}

let loop = null;
export function startBackgroundChecks({ everyMs = 120_000 } = {}) {
  if (loop) return;
  loop = setInterval(async () => {
    const open = entries.filter((e) => isOpen(e) && (!e.checkedAt || Date.now() - e.checkedAt > 90_000)).slice(0, 50);
    for (const e of open) await check(e);
    if (new Date().getMinutes() === 0) prune();
  }, everyMs);
  loop.unref?.();
}

// ---- Tech bar visits that started outside Aura (or before this log existed) ------
// Read from ServiceNow so the tech bar history is complete (kiosk, portal, older visits).
export async function walkupsFromServiceNow(user) {
  const items = [];
  const known = new Set(entries.filter((e) => e.upn === key(user)).map((e) => e.ref?.number).filter(Boolean));
  const notes = [];
  try {
    const caller = await snow.getCaller(user);
    const qs = new URLSearchParams({
      sysparm_query: `type=walkup^opened_for=${caller}^sys_created_on>=javascript:gs.daysAgoStart(365)^ORDERBYDESCsys_created_on`,
      sysparm_fields: 'sys_id,number,state,location,short_description,assigned_to,sys_created_on,sys_updated_on',
      sysparm_display_value: 'all',
      sysparm_limit: '50',
    });
    for (const it of await snow.snow(`/api/now/table/interaction?${qs}`)) {
      const number = it.number?.value;
      if (!number || known.has(number)) continue;
      const st = it.state?.value;
      items.push({
        id: `sn-walkup-${it.sys_id?.value}`,
        source: 'servicenow',
        type: 'walkup_checkin',
        title: `Checked in at ${it.location?.display_value || 'the tech bar'}`,
        device: null,
        ref: { system: 'servicenow', id: it.sys_id?.value, number },
        meta: { reason: it.short_description?.value || null },
        status: st === 'closed_complete' ? 'succeeded' : st === 'closed_abandoned' ? 'cancelled' : 'in_progress',
        statusText: st === 'closed_complete' ? 'Visit completed' : st === 'closed_abandoned' ? 'Cancelled or closed without a visit' : st === 'work_in_progress' ? 'Being served' : 'Waiting in the queue',
        result: it.short_description?.value ? `Reason: ${it.short_description.value}` : null,
        createdAt: snUtc(it.sys_created_on?.value),
        updatedAt: snUtc(it.sys_updated_on?.value),
        finalAt: null,
      });
    }
  } catch (e) {
    notes.push('tech bar visits');
    if (!e.notConnected) console.error(`[activity] ServiceNow walk-ups: ${e.message}`);
  }
  return { items, notes };
}

load();
