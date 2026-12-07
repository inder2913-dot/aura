// GoTo (LogMeIn) Rescue: start a support session with screen share / control,
// and follow its status (Rescue API getSession_v3).
import crypto from 'node:crypto';
import { config } from '../config.js';

const r = config.rescue;

// The channel's ID is the EntryID in the channel link (also accepted from RESCUE_CHANNEL_ID).
export const channelId = () => {
  if (r.channelId) return r.channelId;
  try {
    return r.channelLink ? new URL(r.channelLink).searchParams.get('EntryID') : null;
  } catch {
    return null;
  }
};
// Status tracking needs an authcode and a channel to look in.
export const canTrack = () => !!(r.authCode && r.channelLink && channelId());

// Sessions started from Aura: ref -> { upn, name, started }. Lets a user see only their own.
const started = new Map();

export async function startSession(user, { issue }) {
  const ref = `AURA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  if (r.channelLink) {
    // Channel link: the session waits in the channel queue. Fields show in the technician console:
    // name = Custom Field 0, comment1..3 = Custom Fields 1..3.
    const url = new URL(r.channelLink);
    url.searchParams.set('name', user.name || '');
    url.searchParams.set('comment1', (issue || '').slice(0, 120));
    url.searchParams.set('comment2', user.upn || '');
    url.searchParams.set('comment3', ref);
    started.set(ref, { upn: user.upn, name: user.name, at: Date.now() });
    return { mode: 'channel', joinUrl: url.toString(), ref: canTrack() ? ref : null };
  }
  // Private PIN session -> lands in the technician queue with the user's details.
  const params = new URLSearchParams({
    authcode: r.authCode,
    cfield0: user.name || '',
    cfield1: user.upn || '',
    cfield2: (issue || '').slice(0, 120),
    tracking0: user.oid || '',
  });
  const res = await fetch(`${r.baseUrl}/API/requestPINCode.aspx`, { method: 'POST', body: params });
  const text = (await res.text()).trim();
  // Response looks like "OK:123456" on success.
  const m = /^OK:?\s*(\d+)/i.exec(text) || /PINCODE:\s*(\d+)/i.exec(text);
  if (!m) throw new Error(`Rescue PIN request failed: ${text.slice(0, 200)}`);
  return { mode: 'pin', pin: m[1], joinUrl: `${r.baseUrl}/R?i=2&Code=${m[1]}` };
}

// The engineer created a PIN session in the Technician Console and read the 6-digit PIN to the
// user (the old "calling card" way, without an installed applet). The same link the Rescue
// PIN page uses downloads the small support app already tied to that session.
export function joinWithPin(pin) {
  return { mode: 'pin', pin, joinUrl: `${r.baseUrl}/R?i=2&Code=${pin}`, ref: null };
}

// getSession_v3 returns "OK" then a pipe-separated table (header row first).
export async function channelSessions() {
  const url = `${r.baseUrl}/API/getSession_v3.aspx?${new URLSearchParams({ node: channelId(), noderef: 'CHANNEL', authcode: r.authCode })}`;
  const text = (await (await fetch(url)).text()).trim();
  if (!/^OK/.test(text)) throw new Error(`Rescue getSession_v3: ${text.slice(0, 120)}`);
  const lines = text.replace(/^OK\s*/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const head = lines.shift()?.split('|').map((h) => h.trim()) || [];
  return lines.map((l) => {
    const cells = l.split('|');
    return Object.fromEntries(head.map((h, i) => [h, (cells[i] || '').trim()]));
  });
}

const ENDED = /closed|timed out|expired|declined|aborted|revoked|disconnected|offline|not available/i;

export async function sessionStatus(user, ref) {
  const mine = started.get(ref);
  if (!mine || mine.upn !== user.upn) {
    const e = new Error('Unknown support session');
    e.status = 404;
    throw e;
  }
  const rows = await channelSessions();
  const row = rows.find((s) => Object.values(s).some((v) => v === ref));
  if (!row) return { state: 'not_started' }; // applet not run yet, or the session already left the list
  const status = row.Status || '';
  const state = ENDED.test(status) ? 'ended'
    : /^active/i.test(status) ? 'active'
    : /connecting|reconnecting|rebooting|rebooted/i.test(status) ? 'connecting'
    : /hold/i.test(status) ? 'on_hold'
    : /transfer/i.test(status) ? 'transferring'
    : 'waiting';
  return { state, status, technician: row.Technician || null, waitingSeconds: Number(row['Waiting Time']) || null };
}
