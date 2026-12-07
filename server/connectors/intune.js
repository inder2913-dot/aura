// Intune via Microsoft Graph: devices, eligible apps, installs and remediations.
import { config, parsePairs } from '../config.js';
import { graph, getUserGroupIds } from './graph.js';

const esc = (s) => String(s).replace(/'/g, "''");

export async function getDevices(user) {
  const sel =
    'id,deviceName,model,manufacturer,operatingSystem,osVersion,complianceState,lastSyncDateTime,serialNumber,totalStorageSpaceInBytes,freeStorageSpaceInBytes,isEncrypted,enrolledDateTime,managedDeviceOwnerType,azureADDeviceId,userPrincipalName';
  const r = await graph(
    `/deviceManagement/managedDevices?$filter=userPrincipalName eq '${esc(user.upn)}'&$select=${sel}`,
  );
  return r.value.map((d) => ({
    id: d.id,
    name: d.deviceName,
    model: d.model,
    manufacturer: d.manufacturer,
    os: `${d.operatingSystem} ${d.osVersion}`,
    compliance: d.complianceState,
    lastSync: d.lastSyncDateTime,
    serial: d.serialNumber,
    storageTotalGb: +(d.totalStorageSpaceInBytes / 1e9).toFixed(0),
    storageFreeGb: +(d.freeStorageSpaceInBytes / 1e9).toFixed(0),
    encrypted: d.isEncrypted,
    enrolled: d.enrolledDateTime,
    ownership: d.managedDeviceOwnerType,
    entraDeviceId: d.azureADDeviceId,
  }));
}

async function assertOwnsDevice(user, deviceId) {
  const d = await graph(`/deviceManagement/managedDevices/${deviceId}?$select=id,userPrincipalName,azureADDeviceId,deviceName`);
  if (d.userPrincipalName?.toLowerCase() !== user.upn.toLowerCase()) {
    const e = new Error('That device is not assigned to you');
    e.status = 403;
    throw e;
  }
  return d;
}

export async function syncDevice(user, deviceId) {
  await assertOwnsDevice(user, deviceId);
  await graph(`/deviceManagement/managedDevices/${deviceId}/syncDevice`, { method: 'POST' });
  return { ok: true, message: 'Sync requested. Your device will check in with Intune shortly.' };
}

// Apps the user is eligible for = Windows apps with an "available" assignment
// targeting a group the user belongs to (or All Users).
export async function getEligibleApps(user, deviceId = null) {
  const groups = new Set(await getUserGroupIds(user.oid));
  const winTypes = ['win32LobApp', 'winGetApp', 'windowsMicrosoftEdgeApp', 'officeSuiteApp', 'windowsUniversalAppX', 'windowsMobileMSI', 'microsoftStoreForBusinessApp'];
  // Beta: v1.0 doesn't reliably return the newer app types (e.g. Microsoft Store app (new) =
  // winGetApp) or their expanded assignments. Only assigned apps are fetched.
  const apps = [];
  let next = `/deviceAppManagement/mobileApps?$filter=isAssigned eq true&$expand=assignments&$top=200`;
  while (next) {
    const page = await graph(next, { version: 'beta' });
    apps.push(...page.value);
    next = page['@odata.nextLink']?.replace(/^https:\/\/graph\.microsoft\.com\/(beta|v1\.0)/, '');
  }
  const windows = apps.filter((a) => winTypes.some((t) => a['@odata.type']?.endsWith(t)));
  // Some list responses leave assignments out; read those apps' assignments one by one.
  await Promise.all(windows.filter((a) => !Array.isArray(a.assignments)).map(async (a) => {
    try { a.assignments = (await graph(`/deviceAppManagement/mobileApps/${a.id}/assignments`, { version: 'beta' })).value || []; } catch { a.assignments = []; }
  }));
  const installGroups = parsePairs(config.intune.installGroups);
  const uninstallGroups = parsePairs(config.intune.uninstallGroups);
  const eligible = windows
    .filter((a) =>
      (a.assignments || []).some(
        (as) =>
          as.intent === 'available' &&
          (as.target?.['@odata.type']?.endsWith('allLicensedUsersAssignmentTarget') ||
            groups.has(as.target?.groupId)),
      ),
    )
    .map((a) => ({
      id: a.id,
      name: a.displayName,
      publisher: a.publisher,
      description: a.description,
      category: a['@odata.type'].split('.').pop(),
      installMode: installGroups[a.id] ? 'push' : 'companyPortal',
      // Uninstall is possible only through Aura's uninstall group, and only when no other Required
      // assignment would put the app straight back (Intune: Required wins over Uninstall).
      // Whether this user installed it from Aura is checked by the route (Aura's own records).
      uninstallable: !!uninstallGroups[a.id] && !(a.assignments || []).some((as) => as.intent === 'required' && as.target?.groupId !== installGroups[a.id]),
      _why: !uninstallGroups[a.id] ? 'no uninstall group in .env (INTUNE_UNINSTALL_GROUPS)'
        : (a.assignments || []).some((as) => as.intent === 'required' && as.target?.groupId !== installGroups[a.id]) ? 'another Required assignment exists' : 'ok',
      // for the device check below (not sent to the browser)
      _pkg: a.packageIdentifier || null,
      _version: a.displayVersion || null,
    }));
  console.log(`[apps] ${user.upn}: ${apps.length} assigned apps in Intune, ${windows.length} for Windows, ${eligible.length} available to this user`);
  if (deviceId) await addDeviceStates(user, deviceId, eligible);
  return eligible.map(({ _pkg, _version, ...a }) => a);
}

// ---- What's on the device: Installed / Update / Installing / Failed / Install ---------------
// Two Intune sources, both read live:
//  - install state per app for this user + device (mobileAppIntentAndStates): quick to update
//    after an install, but has no versions;
//  - the device's software inventory (detectedApps): has installed versions, refreshed by the
//    device about once a day, also lists apps installed outside Intune.
// Latest version: Win32 apps carry it in Intune; Microsoft Store apps follow the Store, so its
// current version is read from the Store catalog (cached 6 h). Store-packaged (MSIX) apps report
// no version there and update themselves, so they never show "Update".
const storeCache = new Map();
async function storeLatestVersion(pkg) {
  if (!pkg) return null;
  const hit = storeCache.get(pkg);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.v;
  let v = null;
  try {
    const r = await fetch(`https://storeedgefd.dsx.mp.microsoft.com/v9.0/packageManifests/${encodeURIComponent(pkg)}`);
    if (r.ok) {
      const j = await r.json();
      const vs = (j?.Data?.Versions || []).map((x) => x.PackageVersion).filter((x) => x && /\d/.test(x) && !/unknown/i.test(x));
      v = vs.sort(cmpVersion).pop() || null;
    }
  } catch { /* catalog unreachable: no update check */ }
  storeCache.set(pkg, { v, at: Date.now() });
  return v;
}
export function cmpVersion(a, b) {
  const pa = String(a).split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = String(b).split(/[^0-9]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}
const SKIP_WORDS = new Set(['microsoft', 'the', 'app', 'for', 'windows', 'dc', 'desktop']);
const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9+]+/g, ' ').trim();
// The device inventory names apps its own way ("Adobe Acrobat (64-bit)", "VLC media player"):
// match on the app's first one or two meaningful words.
function findDetected(app, detected) {
  const words = norm(app.name).split(' ').filter((w) => w && !SKIP_WORDS.has(w));
  if (!words.length) return null;
  const key = words.slice(0, 2).join(' ');
  const hits = detected.filter((d) => {
    const n = norm(d.displayName);
    return n === key || n.startsWith(`${key} `) || n.includes(` ${key} `) || n.endsWith(` ${key}`); // whole words only ("Notepad" is not "Notepad++")
  });
  return hits.sort((x, y) => cmpVersion(x.version || '0', y.version || '0')).pop() || null;
}

async function addDeviceStates(user, deviceId, apps) {
  const d = await graph(`/deviceManagement/managedDevices/${deviceId}?$select=id,userPrincipalName,deviceName`);
  if (d.userPrincipalName?.toLowerCase() !== user.upn.toLowerCase()) return;
  const inv = await graph(`/deviceManagement/managedDevices/${deviceId}/detectedApps?$select=displayName,version,publisher&$top=1000`, { version: 'beta' })
    .catch((e) => { console.error(`[apps] device inventory for ${d.deviceName}: ${e.message}`); return null; });
  const detected = inv?.value || [];
  await Promise.all(apps.map(async (a) => {
    const [rep, latest] = await Promise.all([appReport(a.id, deviceId), a._version ? a._version : storeLatestVersion(a._pkg)]);
    const det = findDetected(a, detected);
    const st = rep?.state || null; // installed | failed | pending | notInstalled | ...
    a.installedVersion = (st === 'installed' && rep?.version) || det?.version || null;
    if (rep?.unconfirmed && !det) a.note = "Installed. Intune couldn't confirm it afterwards; this updates once the device reports its app list.";
    a.latestVersion = latest;
    a._note = rep?.note || (rep ? '' : 'no report');
    if (st === 'pending') a.status = 'installing';
    else if (st === 'uninstalling') a.status = 'uninstalling';
    else if (st === 'installed' || det) a.status = a.installedVersion && latest && cmpVersion(a.installedVersion, latest) < 0 ? 'update' : 'installed';
    else if (st === 'failed' || st === 'notApplicable') { a.status = 'failed'; a.error = rep.error; }
    else a.status = 'notInstalled';
  }));
  console.log(`[apps] ${d.deviceName} (${detected.length} apps in inventory):\n${apps.map((a) => `    ${a.name} = ${a.status}${a.installedVersion ? ` ${a.installedVersion}` : ''}  [${a._note}]`).join('\n')}`);
  for (const a of apps) delete a._note;
}

// Intune's app install status report for one app, narrowed to one device: state, version, error.
// (Works with the app's own permissions, unlike the per-user app state endpoint.)
// Current report: retrieveDeviceAppInstallationStatusReport; the older getDeviceInstallStatusReport
// is tried only if the current one isn't available in the tenant.
const REPORTS = ['retrieveDeviceAppInstallationStatusReport', 'getDeviceInstallStatusReport'];
let reportName = null; // the one that worked, remembered
async function appReport(appId, deviceId) {
  for (const name of reportName ? [reportName] : REPORTS) {
    try {
      const res = await graph(`/deviceManagement/reports/${name}`, {
        method: 'POST',
        version: 'beta',
        raw: true,
        body: { filter: `(ApplicationId eq '${appId}')`, top: 500 },
      });
      const text = await res.text();
      if (!res.ok) {
        if (res.status === 400 && /Resource not found for the segment/i.test(text) && !reportName) continue; // try the other name
        console.error(`[apps] install report ${appId}: ${res.status} ${text.slice(0, 200)}`);
        return null;
      }
      reportName = name;
      const j = JSON.parse(text);
      const cols = (j.Schema || []).map((c) => c.Column);
      const rows = (j.Values || []).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
      const v = rows.find((r) => String(r.DeviceId || '').toLowerCase() === String(deviceId).toLowerCase());
      if (!v) return { state: null, note: `no row for this device (${rows.length} rows; columns ${cols.join('/')})` }; // nothing reported for this device yet
      const raw = String(v.AppInstallState_loc || v.InstallState_loc || v.AppInstallState || v.InstallState || '').toLowerCase();
      // "Not applicable": Intune decided the app doesn't apply to this device (a requirement or
      // install context it doesn't meet) and didn't try to install it.
      const state = /uninstall/.test(raw) && /fail|error/.test(raw) ? 'uninstallFailed'
        : /uninstall/.test(raw) && /pending|progress|requested|waiting/.test(raw) ? 'uninstalling'
        : /fail|error/.test(raw) ? 'failed'
        : /not ?applicable/.test(raw) ? 'notApplicable'
        : /pending|progress|downloading|requested|waiting/.test(raw) ? 'pending'
        : /not ?installed|uninstall|excluded/.test(raw) ? 'notInstalled'
        : /installed|success/.test(raw) ? 'installed' : raw || null;
      const detail = v.AppInstallStateDetails_loc || v.InstallStateDetail_loc || v.AppInstallStateDetails || v.InstallStateDetail || null;
      const code = v.HexErrorCode || (v.ErrorCode ? `0x${(Number(v.ErrorCode) >>> 0).toString(16).toUpperCase()}` : null);
      const meaningful = (x) => x && !/^(none|no error|0|e0|unknown)$/i.test(String(x).trim());
      const error = state === 'notApplicable'
        ? `Intune marked it "Not applicable" to this device${meaningful(detail) ? ` (${detail})` : ''}, so it didn't try to install it.`
        : [meaningful(detail) ? detail : null, code && !/^0x0+$/i.test(code) ? `error ${code}` : null].filter(Boolean).join(' - ') || null;
      // 0x87D1041C = "not detected after installation completed successfully": the installer ran
      // fine but Intune's check afterwards didn't find the app (e.g. the Adobe Reader Store item now
      // installs "Adobe Acrobat (64-bit)"). The app is on the device, so report it as installed.
      if (state === 'failed' && /87D1041C/i.test(`${code} ${detail}`)) {
        return { state: 'installed', version: v.AppVersion || null, error: null, unconfirmed: true, note: `report: ${raw} / not detected after a successful install (0x87D1041C) - treated as installed` };
      }
      return { state, version: v.AppVersion || null, error, note: `report: ${raw || '?'}${detail ? ` / ${detail}` : ''}` };
    } catch (e) {
      console.error(`[apps] install report ${appId}: ${e.message}`);
      return null;
    }
  }
  return null;
}

export async function installError(appId, deviceId) {
  return (await appReport(appId, deviceId))?.error || null;
}
export const installState = appReport;

// Device <-> install/uninstall group membership (Graph: GroupMember.ReadWrite.All).
async function entraObjectId(d) {
  const dev = await graph(`/devices?$filter=deviceId eq '${esc(d.azureADDeviceId)}'&$select=id`);
  const id = dev.value[0]?.id;
  if (!id) throw new Error('This device was not found in Entra ID, so Intune can\'t target it.');
  return id;
}
async function addToGroup(groupId, objectId) {
  const res = await graph(`/groups/${groupId}/members/$ref`, { method: 'POST', raw: true, body: { '@odata.id': `https://graph.microsoft.com/v1.0/directoryObjects/${objectId}` } });
  if (res.ok) return false;
  const text = await res.text();
  if (res.status === 400 && /already exist/i.test(text)) return true;
  if (res.status === 403) throw new Error("Aura isn't allowed to change install groups yet (Graph permission GroupMember.ReadWrite.All). Ask IT to run scripts\\setup-app-installs.ps1.");
  throw new Error(`Couldn't update the app's group (${res.status}): ${text.slice(0, 200)}`);
}
async function removeFromGroup(groupId, objectId) {
  if (!groupId) return;
  const res = await graph(`/groups/${groupId}/members/${objectId}/$ref`, { method: 'DELETE', raw: true });
  if (!res.ok && res.status !== 404) {
    const text = await res.text();
    if (!/does not exist|not found/i.test(text)) throw new Error(`Couldn't update the app's group (${res.status}): ${text.slice(0, 200)}`);
  }
}

// Uninstall: take the device out of the app's install group (else Required would win) and put it in
// the app's uninstall group (Uninstall assignment), then ask the device to check in.
export async function uninstallApp(user, appId, deviceId) {
  const unGroup = parsePairs(config.intune.uninstallGroups)[appId];
  if (!unGroup) throw Object.assign(new Error('This app can\'t be removed from Aura.'), { status: 400 });
  if (!deviceId) throw Object.assign(new Error('Choose the device to remove it from.'), { status: 400 });
  const d = await assertOwnsDevice(user, deviceId);
  const objectId = await entraObjectId(d);
  await removeFromGroup(parsePairs(config.intune.installGroups)[appId], objectId);
  await addToGroup(unGroup, objectId);
  await graph(`/deviceManagement/managedDevices/${deviceId}/syncDevice`, { method: 'POST' });
  return { ok: true, mode: 'push', deviceName: d.deviceName || null, message: 'Removal queued. Your device removes it after its next check-in, usually within a few minutes.' };
}

export async function installApp(user, appId, deviceId) {
  const groupId = parsePairs(config.intune.installGroups)[appId];
  if (!groupId) {
    // No push group configured: hand off to Company Portal, which does the install.
    return { ok: true, mode: 'companyPortal', launchUrl: `companyportal:ApplicationId=${appId}` };
  }
  // One-click install: the app has a Required assignment to its own install group
  // (scripts/setup-app-installs.ps1). Adding the device to that group + a sync makes Intune install it.
  if (!deviceId) throw Object.assign(new Error('Choose the device to install it on.'), { status: 400 });
  const d = await assertOwnsDevice(user, deviceId);
  const objectId = await entraObjectId(d);
  // A device left in the app's uninstall group from an earlier removal: take it out first.
  await removeFromGroup(parsePairs(config.intune.uninstallGroups)[appId], objectId);
  const already = await addToGroup(groupId, objectId);
  await graph(`/deviceManagement/managedDevices/${deviceId}/syncDevice`, { method: 'POST' });
  return {
    ok: true,
    mode: 'push',
    deviceName: d.deviceName || null,
    message: already
      ? 'This app is already set to install on your device. Asked it to check in now.'
      : 'Install queued. Your device installs it after its next check-in, usually within a few minutes.',
  };
}

// Remediations (formerly Proactive Remediations) - Graph beta.
// Only remediations assigned to this device are offered (Intune reports a
// state for each assigned one). On-demand runs would accept any script in the
// tenant, so this keeps users to the fixes IT chose for them.
async function assignedStates(deviceId) {
  const r = await graph(`/deviceManagement/managedDevices/${deviceId}/deviceHealthScriptStates`, { version: 'beta' });
  return r.value || [];
}

export async function getRemediations(user, deviceId) {
  await assertOwnsDevice(user, deviceId);
  const [scripts, states] = await Promise.all([
    graph(`/deviceManagement/deviceHealthScripts?$select=id,displayName,description,publisher`, { version: 'beta' }),
    assignedStates(deviceId),
  ]);
  const byId = Object.fromEntries(states.map((s) => [s.policyId, s]));
  return scripts.value
    .filter((s) => byId[s.id])
    .map((s) => ({
      id: s.id,
      name: s.displayName,
      description: s.description,
      lastRun: byId[s.id].lastStateUpdateDateTime || null,
      detection: byId[s.id].detectionState || 'unknown',
      remediation: byId[s.id].remediationState || 'unknown',
    }));
}

export async function runRemediation(user, deviceId, scriptId) {
  await assertOwnsDevice(user, deviceId);
  if (!(await assignedStates(deviceId)).some((s) => s.policyId === scriptId)) {
    const e = new Error('That fix is not available for this device');
    e.status = 403;
    throw e;
  }
  await graph(`/deviceManagement/managedDevices/${deviceId}/initiateOnDemandProactiveRemediation`, {
    method: 'POST',
    version: 'beta',
    body: { scriptPolicyId: scriptId },
  });
  return { ok: true, message: 'Fix sent to your device. Results usually appear within a few minutes.' };
}

// ---- Device health from Intune ----------------------------------------------
// Uses only what Intune already collects: the managed device record, Defender
// status, compliance policy results and (if licensed) Endpoint analytics.
// Each extra source is optional: if it fails, it's logged and left out.
const optional = (label, p) =>
  p.catch((e) => {
    console.error(`[intune] ${label}: ${e.message}`);
    return null;
  });
const daysSince = (t) => (t ? Math.floor((Date.now() - Date.parse(t)) / 86_400_000) : undefined);
const gib = (b) => (b ? Math.round(b / 1024 ** 3) : undefined);

export async function getDeviceHealth(user, deviceId) {
  await assertOwnsDevice(user, deviceId);
  const d = await graph(
    `/deviceManagement/managedDevices/${deviceId}?$select=id,deviceName,model,manufacturer,operatingSystem,osVersion,complianceState,lastSyncDateTime,serialNumber,totalStorageSpaceInBytes,freeStorageSpaceInBytes,isEncrypted,enrolledDateTime,managedDeviceOwnerType,physicalMemoryInBytes`,
    { version: 'beta' },
  );
  const name = esc(d.deviceName);
  const [prot, policies, scores, perf] = await Promise.all([
    optional('Defender status', graph(`/deviceManagement/managedDevices/${deviceId}/windowsProtectionState`, { version: 'beta' })),
    optional('compliance policies', graph(`/deviceManagement/managedDevices/${deviceId}/deviceCompliancePolicyStates`)),
    optional('Endpoint analytics scores', graph(`/deviceManagement/userExperienceAnalyticsDeviceScores?$filter=deviceName eq '${name}'`, { version: 'beta' })),
    optional('Endpoint analytics performance', graph(`/deviceManagement/userExperienceAnalyticsDevicePerformance?$filter=deviceName eq '${name}'`, { version: 'beta' })),
  ]);
  const score = scores?.value?.[0];
  const boot = perf?.value?.[0];
  const freeGb = gib(d.freeStorageSpaceInBytes);
  const syncDays = daysSince(d.lastSyncDateTime);

  const checks = [
    { key: 'compliance', label: 'Company policy compliance', value: d.complianceState === 'compliant' ? 'Compliant' : d.complianceState || 'unknown', ok: d.complianceState === 'compliant' },
    { key: 'encryption', label: 'Disk encryption (BitLocker)', value: d.isEncrypted ? 'On' : 'Off', ok: !!d.isEncrypted },
    freeGb !== undefined ? { key: 'disk', label: 'Free disk space', value: freeGb, unit: 'GB', warnBelow: 15 } : null,
    syncDays !== undefined ? { key: 'sync', label: 'Days since last check-in with Intune', value: syncDays, unit: 'd', warn: 7 } : null,
  ];
  if (prot) {
    const on = prot.realTimeProtectionEnabled && prot.malwareProtectionEnabled !== false;
    checks.push({ key: 'antivirus', label: 'Microsoft Defender', value: !on ? 'Protection off' : prot.signatureUpdateOverdue ? 'Definitions out of date' : 'Protected', ok: on && !prot.signatureUpdateOverdue });
    if (prot.rebootRequired) checks.push({ key: 'restart', label: 'Restart needed to finish security updates', value: 'Yes', ok: false });
  }
  for (const p of policies?.value || []) {
    if (['nonCompliant', 'error', 'conflict'].includes(p.state)) checks.push({ key: 'policy', label: `Policy: ${p.displayName}`, value: p.state === 'nonCompliant' ? 'Not met' : p.state, ok: false });
  }
  if (boot?.coreBootTimeInMs) checks.push({ key: 'boot', label: 'Boot time', value: Math.round(boot.coreBootTimeInMs / 1000), unit: 's', warn: 90 });
  if (boot?.coreLoginTimeInMs) checks.push({ key: 'login', label: 'Sign-in time', value: Math.round(boot.coreLoginTimeInMs / 1000), unit: 's', warn: 60 });
  if (boot?.blueScreenCount !== undefined && boot?.blueScreenCount !== null) checks.push({ key: 'bsod', label: 'System crashes (blue screens)', value: boot.blueScreenCount, unit: '', warn: 1 });
  if (boot?.restartCount !== undefined && boot?.restartCount !== null) checks.push({ key: 'restarts', label: 'Restarts (recent)', value: boot.restartCount, unit: '', warn: 30 });

  return {
    found: true,
    source: 'intune',
    // Endpoint analytics scores run 0-100; Aura shows them out of 10.
    dexScore: typeof score?.endpointAnalyticsScore === 'number' ? +(score.endpointAnalyticsScore / 10).toFixed(1) : undefined,
    scoreLabel: 'Endpoint analytics score',
    lastSeen: d.lastSyncDateTime,
    checks: checks.filter(Boolean),
    info: [
      { label: 'Operating system', value: `${d.operatingSystem} ${d.osVersion}` },
      { label: 'Model', value: [d.manufacturer, d.model].filter(Boolean).join(' ') || undefined },
      { label: 'Serial number', value: d.serialNumber || undefined },
      { label: 'Memory', value: gib(d.physicalMemoryInBytes) ? `${gib(d.physicalMemoryInBytes)} GB` : undefined },
      { label: 'Storage', value: d.totalStorageSpaceInBytes ? `${freeGb} GB free of ${gib(d.totalStorageSpaceInBytes)} GB` : undefined },
      { label: 'Ownership', value: d.managedDeviceOwnerType === 'company' ? 'Company' : d.managedDeviceOwnerType === 'personal' ? 'Personal' : undefined },
      { label: 'Enrolled', value: d.enrolledDateTime, time: true },
      { label: 'Last check-in', value: d.lastSyncDateTime, time: true },
      score ? { label: 'Startup score', value: score.startupPerformanceScore != null ? Math.round(score.startupPerformanceScore) : undefined } : null,
      score ? { label: 'App reliability score', value: score.appReliabilityScore != null ? Math.round(score.appReliabilityScore) : undefined } : null,
    ].filter((i) => i && i.value !== undefined && i.value !== null && i.value !== ''),
  };
}
