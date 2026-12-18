// Nexthink Infinity: device health via saved NQL API queries, fixes via Remote Actions.
import { config } from '../config.js';
import { clientCredentialsToken } from '../tokens.js';

const nx = config.nexthink;

export const nexthinkToken = () =>
  clientCredentialsToken({
    key: 'nexthink',
    url: `${nx.baseUrl}/api/v1/token`,
    body: { grant_type: 'client_credentials' },
    headers: { Authorization: 'Basic ' + Buffer.from(`${nx.clientId}:${nx.clientSecret}`).toString('base64') },
  });

async function call(path, body, method = 'POST') {
  const res = await fetch(`${nx.baseUrl}${path}`, {
    method,
    // x-utc-times: without it, NQL returns times in the instance's regional time zone.
    headers: { Authorization: `Bearer ${await nexthinkToken()}`, 'Content-Type': 'application/json', Accept: 'application/json', 'x-utc-times': 'true' },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Nexthink ${path} -> ${res.status}: ${await res.text()}`);
  return res.json();
}

// With x-utc-times, NQL returns "YYYY-MM-DD HH:MM:SS" in UTC but with no zone; mark it as UTC.
const utc = (t) => (typeof t === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(t) ? `${t.replace(' ', 'T')}Z` : t);

// ---- Reading NQL rows -------------------------------------------------------
// Column keys come back as written in the query ("device.name") or prefixed with
// the table ("device.antivirus.name"), so match on the exact key or on its suffix.
function field(row, name) {
  if (!row) return undefined;
  if (row[name] !== undefined && row[name] !== null && row[name] !== '') return row[name];
  const key = Object.keys(row).find(
    (k) => k.endsWith(`.${name}`) && (name.includes('.') || k !== 'device.name') && row[k] !== null && row[k] !== '',
  );
  return key ? row[key] : undefined;
}
const num = (v, d = 1) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? undefined : +Number(v).toFixed(d));
const gb = (bytes) => (num(bytes) === undefined ? undefined : num(Number(bytes) / 1024 ** 3, 1));
const yes = (v) => v === true || /^(true|yes|on|enabled|1)$/i.test(String(v ?? ''));
const known = (v) => v !== undefined && v !== null && v !== '';
const when = (row) => Date.parse(utc(field(row, 'time') ?? field(row, 'request_time') ?? field(row, 'start_time') ?? '') || '') || 0;
const DAY = 86_400_000;

// NQL durations may arrive as seconds, or as text like "45s", "1.5min", "1200ms", "1h 2min".
function seconds(v) {
  if (!known(v)) return undefined;
  if (typeof v === 'number' || /^\s*[\d.]+\s*$/.test(v)) return Math.round(Number(v));
  const unit = { ms: 0.001, s: 1, sec: 1, min: 60, m: 60, h: 3600, d: 86400 };
  let total = 0, hit = false;
  for (const [, n, u] of String(v).matchAll(/([\d.]+)\s*(ms|sec|min|s|m|h|d)\b/gi)) {
    total += Number(n) * unit[u.toLowerCase()];
    hit = true;
  }
  return hit ? Math.round(total) : undefined;
}

export const rows = async (queryId, parameters) =>
  (await call('/api/v2/nql/execute', { queryId, parameters })).data || [];

// Optional queries: a missing or failing one is logged and skipped.
const tryRows = (queryId, parameters) =>
  rows(queryId, parameters).catch((e) => {
    console.error(`[nexthink] query ${queryId}: ${e.message}`);
    return [];
  });

// ---- Device health -----------------------------------------------------------
// Uses the NQL API queries saved in Nexthink (Administration > NQL API queries),
// all taking $device_name. See docs/INTEGRATION-GUIDE.md for their NQL.
const Q = {
  performance: '#device_performance_daily',
  cpus: '#device_cpus',
  appCrashes: '#device_app_crashes',
  systemCrashes: '#device_system_crashes',
  antiviruses: '#device_antiviruses',
  firewalls: '#device_firewalls',
  remoteActions: '#device_remote_actions',
  // DEX score (0-100, computed daily by Nexthink). Aura shows it on a 0-10 scale.
  dexScore: '#device_dex_score',
};

const cache = new Map(); // deviceName -> { at, data }; keeps Home + Health from re-running ~8 queries
const CACHE_MS = 30_000;

export async function deviceHealth(deviceName, { fresh = false } = {}) {
  const hit = cache.get(deviceName);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const data = await loadHealth(deviceName);
  cache.set(deviceName, { at: Date.now(), data });
  return data;
}

async function loadHealth(deviceName) {
  const p = { device_name: deviceName };
  const [inv] = await rows(nx.deviceQueryId, p); // main query: decides whether Nexthink knows the device
  if (!inv) return { found: false };
  const [perf, cpus, appCrashes, sysCrashes, avs, fws, actions, dex] = await Promise.all(
    [Q.performance, Q.cpus, Q.appCrashes, Q.systemCrashes, Q.antiviruses, Q.firewalls, Q.remoteActions, Q.dexScore].map((q) => tryRows(q, p)),
  );

  // Performance: the most recent day that has data.
  const day = [...perf].sort((a, b) => when(b) - when(a)).find((r) => known(field(r, 'avg_cpu_usage')));
  const used = Number(field(day, 'avg_used_memory'));
  const free = Number(field(day, 'avg_free_memory'));
  const totalMem = num(field(inv, 'hardware.memory'), 0);
  const memPct = used >= 0 && free >= 0 && used + free > 0 ? num((used / (used + free)) * 100) : totalMem && used >= 0 ? num((used / totalMem) * 100) : undefined;
  let driveUse = num(field(day, 'avg_system_drive_usage'), 3);
  if (driveUse !== undefined && driveUse <= 1) driveUse = num(driveUse * 100);

  // Crashes in the last 7 days, grouped by app.
  const since = Date.now() - 7 * DAY;
  const recentApp = appCrashes.filter((r) => when(r) >= since);
  const byApp = {};
  for (const r of recentApp) {
    const app = field(r, 'application.name') || field(r, 'binary.name') || 'Unknown app';
    byApp[app] = (byApp[app] || 0) + (Number(field(r, 'number_of_crashes')) || 1);
  }
  const appCrashCount = Object.values(byApp).reduce((a, b) => a + b, 0);
  const recentSys = sysCrashes.filter((r) => when(r) >= since);
  const sysCrashCount = recentSys.reduce((a, r) => a + (Number(field(r, 'number_of_system_crashes')) || 1), 0);

  const os = [field(inv, 'operating_system.name'), field(inv, 'operating_system.build') && `build ${field(inv, 'operating_system.build')}`].filter(Boolean).join(', ');
  const hw = [field(inv, 'hardware.manufacturer'), field(inv, 'hardware.model')].filter(Boolean).join(' ');
  const cpu = field(cpus[0], 'name');
  const cores = field(cpus[0], 'number_of_cores');

  const checks = [
    { key: 'cpu', label: 'CPU usage (last day avg)', value: num(field(day, 'avg_cpu_usage')), unit: '%', warn: 80 },
    { key: 'memory', label: 'Memory usage (last day avg)', value: memPct, unit: '%', warn: 85 },
    { key: 'disk', label: 'Free space on system drive', value: gb(field(day, 'avg_system_drive_free_space')), unit: 'GB', warnBelow: 15 },
    { key: 'boot', label: 'Last boot time', value: seconds(field(inv, 'boot.last_full_boot_duration')), unit: 's', warn: 90 },
    { key: 'uptime', label: 'Days since restart', value: num(field(inv, 'boot.days_since_last_full_boot'), 0), unit: 'd', warn: 7 },
    perf.length || appCrashes.length ? { key: 'crashes', label: 'App crashes (7 days)', value: appCrashCount, unit: '', warn: 3 } : null,
    perf.length || sysCrashes.length ? { key: 'bsod', label: 'System crashes (7 days)', value: sysCrashCount, unit: '', warn: 1 } : null,
    ...avs.map((r) => ({ key: 'antivirus', label: `Antivirus: ${field(r, 'name') || 'unknown'}`, value: yes(field(r, 'is_up_to_date')) && yes(field(r, 'real_time_protection')) ? 'Protected' : !yes(field(r, 'real_time_protection')) ? 'Protection off' : 'Out of date', ok: yes(field(r, 'is_up_to_date')) && yes(field(r, 'real_time_protection')) })),
    ...fws.map((r) => ({ key: 'firewall', label: `Firewall: ${field(r, 'name') || 'unknown'}`, value: yes(field(r, 'real_time_protection')) ? 'On' : 'Off', ok: yes(field(r, 'real_time_protection')) })),
  ].filter((c) => c && c.value !== undefined);

  return {
    found: true,
    // Nexthink scores 0-100 once a day; no row (or no value) yet means no score, not a bad one.
    dexScore: (() => { const v = num(field(dex[0], 'dex_score'), 1); return v === undefined ? undefined : +(v / 10).toFixed(1); })(),
    scoreLabel: 'Nexthink DEX score',
    collectorUid: field(inv, 'collector.uid'),
    lastSeen: utc(field(inv, 'last_seen')),
    checks,
    info: [
      { label: 'Operating system', value: os || undefined },
      { label: 'Model', value: hw || undefined },
      { label: 'Serial number', value: field(inv, 'hardware.chassis_serial_number') ?? field(inv, 'hardware.bios_serial_number') },
      { label: 'Processor', value: cpu ? `${cpu}${cores ? ` (${cores} cores)` : ''}` : undefined },
      { label: 'Memory', value: gb(totalMem) !== undefined ? `${Math.round(gb(totalMem))} GB` : undefined },
      { label: 'System drive used', value: driveUse !== undefined ? `${driveUse}%` : undefined },
      { label: 'Last restart', value: utc(field(inv, 'boot.last_full_boot_time')), time: true },
      { label: 'Last signed-in user', value: field(inv, 'login.last_login_user_name') },
    ].filter((i) => known(i.value)),
    crashes: Object.entries(byApp).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([app, count]) => ({ app, count })),
    systemCrashes: recentSys.slice(0, 5).map((r) => ({ time: utc(field(r, 'time')), label: field(r, 'label') || field(r, 'error_code_hexadecimal') || 'System crash' })),
    recentFixes: [...actions].sort((a, b) => when(b) - when(a)).slice(0, 5).map((r) => ({ time: utc(field(r, 'request_time')), name: field(r, 'remote_action.name'), status: field(r, 'status') })),
  };
}

// Result of one quick fix, by the requestId the execute call returned.
export async function remoteActionResult(requestId) {
  const r = (await rows('#remote_action_result', { request_id: requestId }))[0];
  if (!r) return { status: 'pending' };
  return { device: field(r, 'device.name'), status: String(field(r, 'status') || 'pending').toLowerCase(), details: field(r, 'status_details') || null, outputs: field(r, 'outputs') || null };
}

// Remote actions offered to end users. NEXTHINK_REMOTE_ACTIONS is the allowlist:
// "#id=Label;#id2" (the label is optional). Names and descriptions come from Nexthink
// (GET /api/v1/act/remote-action); only actions enabled for API use are offered.
const allowlist = () =>
  (nx.remoteActions || '')
    .split(';')
    .map((p) => p.split('=').map((x) => x.trim()))
    .filter(([id]) => id)
    .map(([id, label]) => ({ id, label: label || null }));

// Nexthink lists IDs without "#"; accept them with or without it.
const bare = (id) => String(id || '').trim().replace(/^#/, '');

// Input values: NEXTHINK_REMOTE_ACTION_PARAMS="action_id.Input=value;..." overrides;
// otherwise the first allowed value Nexthink lists for the input.
const paramOverrides = () => {
  const out = {};
  for (const part of (nx.remoteActionParams || '').split(';')) {
    const m = /^\s*#?([^.=\s]+)\.([^=]+?)\s*=\s*(.*?)\s*$/.exec(part);
    if (m) (out[m[1]] ||= {})[m[2]] = m[3];
  }
  return out;
};

// Returns { params } or { problem } for an action from the Nexthink list.
function buildParams(a) {
  const over = paramOverrides()[bare(a.id)] || {};
  const params = {};
  for (const input of a.scriptInfo?.inputs || []) {
    if (input.usedByWindows === false) continue;
    const key = input.id || input.name;
    const options = input.options || [];
    let value = over[key] ?? over[input.name];
    if (value !== undefined && !input.allowCustomValue && options.length) {
      const match = options.find((o) => String(o).toLowerCase() === String(value).toLowerCase());
      if (match === undefined) return { problem: `value "${value}" for ${key} is not allowed (allowed: ${options.join(', ')})` };
      value = match;
    }
    if (value === undefined) value = options[0];
    if (value === undefined) return { problem: `input ${key} has no value: set it in NEXTHINK_REMOTE_ACTION_PARAMS` };
    params[key] = String(value);
  }
  return { params };
}

const actionParams = new Map(); // id -> params to send

let catalogCache = { at: 0, list: null };

export async function remoteActionCatalog() {
  const allowed = allowlist();
  if (!allowed.length) return [];
  if (catalogCache.list && Date.now() - catalogCache.at < 5 * 60_000) return catalogCache.list;
  actionParams.clear();
  let byId = null;
  try {
    const all = await call('/api/v1/act/remote-action', null, 'GET');
    byId = new Map((Array.isArray(all) ? all : all?.remoteActions || all?.data || []).map((a) => [bare(a.id), a]));
  } catch (e) {
    // Without the list (e.g. the API credential lacks the permission), fall back to the labels in .env.
    console.error(`[nexthink] remote action list: ${e.message}`);
  }
  const list = allowed
    .map(({ id, label }) => {
      const a = byId?.get(bare(id));
      if (byId && !a) { console.error(`[nexthink] remote action ${id} not found in Nexthink`); return null; }
      if (a && a.targeting && a.targeting.apiEnabled === false) { console.error(`[nexthink] remote action ${id} is not enabled for API use`); return null; }
      if (a) {
        const { params, problem } = buildParams(a);
        if (problem) { console.error(`[nexthink] remote action ${id}: ${problem}`); return null; }
        actionParams.set(a.id, params);
        if (Object.keys(params).length) console.log(`[nexthink] remote action ${a.id} inputs: ${JSON.stringify(params)}`);
      }
      // Send Nexthink's own spelling of the ID when executing.
      return { id: a?.id || id, name: label || a?.name || bare(id), description: a?.description || '' };
    })
    .filter(Boolean);
  catalogCache = { at: Date.now(), list };
  return list;
}

export async function runRemoteAction(collectorUid, remoteActionId) {
  const action = (await remoteActionCatalog()).find((a) => bare(a.id) === bare(remoteActionId));
  if (!action) {
    const e = new Error('That action is not offered to end users');
    e.status = 400;
    throw e;
  }
  const r = await call('/api/v1/act/execute', {
    remoteActionId: action.id,
    params: actionParams.get(action.id) || {},
    devices: [collectorUid],
    triggerInfo: { externalSource: 'Hexaware Aura', reason: 'Self-service quick fix started by the device user' },
  });
  return { ok: true, requestId: r.requestId, message: 'Fix started on your device.' };
}
