import { getToken } from './auth.js';

// 502/503/504 come from the dev proxy while the Aura API restarts (it restarts on every code
// change) or is stopped. Reads retry once after a short pause; writes never retry on their
// own, since the first attempt may already have reached ServiceNow.
const DOWN = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function api(path, { method = 'GET', body } = {}, attempt = 0) {
  const token = await getToken();
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    res = { ok: false, status: 503, json: async () => ({}) }; // network error: same as "server not answering"
  }
  if (DOWN.has(res.status) && method === 'GET' && attempt === 0) {
    await sleep(2500);
    return api(path, { method, body }, 1);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error
      || (DOWN.has(res.status)
        ? (method === 'GET'
          ? "Aura's server isn't answering. It may be restarting. Try again in a few seconds."
          : "Aura's server didn't answer, so this may not have gone through. Wait a few seconds, check whether it appeared, then try again.")
        : `Request failed (${res.status})`);
    throw Object.assign(new Error(msg), { notConnected: data.notConnected, status: res.status, code: data.code, current: data.current });
  }
  return data;
}

// Binary from the Aura API (e.g. a knowledge article image), as an object URL for <img src>.
export async function apiBlobUrl(path) {
  const token = await getToken();
  const res = await fetch(`/api${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return URL.createObjectURL(await res.blob());
}
