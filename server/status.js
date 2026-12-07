// Connection status: a system is "live" only after a real API call succeeds.
// States: live | error (configured, but the call failed) | off (not configured)
//         | unverified (configured, but there is no harmless call to test it).
import { config, live } from './config.js';
import { graph } from './connectors/graph.js';
import { snow } from './connectors/servicenow.js';
import { nexthinkToken } from './connectors/nexthink.js';
import { channelSessions as rescueSessions } from './connectors/rescue.js';

const TIMEOUT_MS = 10_000;
const MAX_AGE_MS = 30_000;

const withTimeout = (p) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), TIMEOUT_MS))]);

// Short, non-secret reason for the UI. The full message goes to the console.
function reason(e) {
  const m = String(e?.message || e);
  if (/timed out/i.test(m)) return 'no response (timed out)';
  if (/invalid_client|401|unauthori[sz]ed|not authenticated|INVALID_SECRETAUTHCODE|NOTLOGGEDIN|USER_DELETED_OR_DISABLED/i.test(m)) return 'credentials rejected';
  if (/INVALIDPARAM_NODE/.test(m)) return 'channel not found';
  if (/403|forbidden|insufficient/i.test(m)) return 'permission denied';
  if (/404/.test(m)) return 'address not found';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|getaddrinfo/i.test(m)) return 'cannot reach the server';
  return 'connection failed';
}

const probes = {
  entra: async () => (live.graph ? (await graph('/users?$top=1&$select=id'), 'live') : 'off'),
  intune: async () => (live.graph ? (await graph('/deviceManagement/managedDevices?$top=1&$select=id'), 'live') : 'off'),
  servicenow: async () =>
    live.servicenow ? (await snow('/api/now/table/sys_user?sysparm_limit=1&sysparm_fields=sys_id'), 'live') : 'off',
  nexthink: async () => (live.nexthink ? (await nexthinkToken(), 'live') : 'off'),
  rescue: async () => {
    if (config.rescue.channelLink && config.rescue.authCode) {
      // Real API call: list the channel's sessions (also proves the authcode works).
      await rescueSessions();
      return 'live';
    }
    if (config.rescue.channelLink) {
      // HEAD only: the link serves the Rescue applet, so don't download it on every check.
      let res = await fetch(config.rescue.channelLink, { method: 'HEAD', redirect: 'follow' });
      if (res.status === 405 || res.status === 501) {
        res = await fetch(config.rescue.channelLink, { method: 'GET', redirect: 'follow' });
        res.body?.cancel();
      }
      if (!res.ok) throw new Error(`Rescue channel link -> ${res.status}`);
      return 'live';
    }
    // Requesting a PIN would open a real support session, so it is not tested.
    return config.rescue.authCode ? 'unverified' : 'off';
  },
  // EMA: only reachability is checked (no EMA API calls yet).
  ema: async () => {
    if (!live.ema) return 'off';
    const res = await fetch(config.ema.url, { redirect: 'follow' });
    if (res.status >= 500) throw new Error(`Intel EMA -> ${res.status}`);
    return 'unverified';
  },
};

let last = { at: 0, status: null };
let running = null;

export async function checkConnections({ force = false, log = false } = {}) {
  if (!force && last.status && Date.now() - last.at < MAX_AGE_MS) return last.status;
  if (running) return running;
  running = (async () => {
    const entries = await Promise.all(
      Object.entries(probes).map(async ([k, probe]) => {
        try {
          return [k, { state: await withTimeout(probe()) }];
        } catch (e) {
          console.error(`[status] ${k}: ${e.message}`);
          return [k, { state: 'error', reason: reason(e) }];
        }
      }),
    );
    const status = Object.fromEntries(entries);
    last = { at: Date.now(), status };
    if (log) {
      console.log(
        'Integrations:',
        Object.entries(status).map(([k, v]) => `${k}=${v.state}${v.reason ? ` (${v.reason})` : ''}`).join(' '),
      );
    }
    return status;
  })().finally(() => (running = null));
  return running;
}
