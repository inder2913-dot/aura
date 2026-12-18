// Screen time for "Take a break" when Aura is hosted (Render): read from Nexthink.
//
// Nexthink's collector on each PC records how long the user was actively using the session
// (session.events -> user_interaction_time: keyboard/mouse activity). Two saved NQL API queries,
// both taking $device_name, give it per 15 minutes for the last 24 hours and per day for 7 days
// (NQL in docs/NEW-FEATURES-SETUP.md). Aura turns that into the same summary the on-device
// tracker produces, so the Take a break page and the reminders work the same way.
//
// Rules: a 15-minute slot with 5+ minutes of activity counts as "in use"; a slot with less than
// that (the user was away 10+ minutes) counts as a break. Nexthink data arrives with a delay of
// roughly 5-15 minutes, so "since your last break" can lag a little.
import { config } from './config.js';
import { rows } from './connectors/nexthink.js';

const SLOT_SEC = 15 * 60;
const ACTIVE_SLOT_SEC = 5 * 60;
const CACHE_MS = 5 * 60_000;
const cache = new Map();

const utc = (t) => (typeof t === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(t) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(t) ? `${t.replace(' ', 'T')}Z` : t);
function pick(row, ...names) {
  for (const n of names) {
    if (row[n] != null && row[n] !== '') return row[n];
    const k = Object.keys(row).find((x) => x.endsWith(`.${n}`) && row[x] != null && row[x] !== '');
    if (k) return row[k];
  }
  return undefined;
}
// NQL durations come back as seconds, milliseconds or text like "12min 30s".
function secs(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v > 100_000 ? Math.round(v / 1000) : Math.round(v);
  if (/^\s*[\d.]+\s*$/.test(v)) return Math.round(Number(v));
  const unit = { ms: 0.001, s: 1, sec: 1, min: 60, m: 60, h: 3600, d: 86400 };
  let total = 0;
  for (const [, n, u] of String(v).matchAll(/([\d.]+)\s*(ms|sec|min|s|m|h|d)\b/gi)) total += Number(n) * unit[u.toLowerCase()];
  return Math.round(total);
}
const slots = (data) => data
  .map((r) => ({ start: Date.parse(utc(pick(r, 'start_time', 'time'))), end: Date.parse(utc(pick(r, 'end_time'))) || null, sec: secs(pick(r, 'active', 'user_interaction_time')) }))
  .filter((s) => Number.isFinite(s.start))
  .map((s) => ({ ...s, end: s.end || s.start + SLOT_SEC, sec: Math.min(s.sec, SLOT_SEC) }))
  .sort((a, b) => a.start - b.start);

async function load(deviceName) {
  const hit = cache.get(deviceName);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const p = { device_name: deviceName };
  const [day, week] = await Promise.all([
    rows(config.nexthink.screenTimeDayQuery, p),
    rows(config.nexthink.screenTimeWeekQuery, p).catch((e) => { console.error(`[screentime] week query: ${e.message}`); return []; }),
  ]);
  const value = { day: slots(day), week: slots(week) };
  cache.set(deviceName, { at: Date.now(), value });
  return value;
}

// tzOffset: the browser's Date#getTimezoneOffset() (minutes; IST = -330), so "today" and hours are local.
export async function summary(deviceName, tzOffset = 0, now = Date.now()) {
  let data;
  try {
    data = await load(deviceName);
  } catch (e) {
    console.error(`[screentime] ${e.message}`);
    const missing = /404|not found|does not exist|unknown query/i.test(e.message);
    return { available: false, reason: missing ? "the screen-time queries haven't been set up in Nexthink yet" : "Nexthink didn't answer. Try again in a few minutes." };
  }
  return build(data, deviceName, tzOffset, now);
}

// Exported for tests: turns Nexthink slots into the Take a break summary.
export function build(data, deviceName, tzOffset = 0, now = Date.now()) {
  const off = -Number(tzOffset || 0) * 60_000; // local = utc + off
  const local = (ms) => new Date(ms + off);
  const dayKey = (ms) => local(ms).toISOString().slice(0, 10);
  const todayKey = dayKey(now);
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());

  const today = data.day.filter((s) => dayKey(s.start) === todayKey);
  const hourly = Array(24).fill(0);
  let late = 0;
  for (const s of today) {
    const h = local(s.start).getUTCHours();
    hourly[h] += s.sec;
    if (h >= 21 || h < 6) late += s.sec;
  }
  const active = (s) => s.sec >= ACTIVE_SLOT_SEC;
  // Streaks of in-use slots (a gap with no slot at all also ends a streak).
  const streaks = [];
  let cur = null;
  for (const s of today) {
    if (active(s) && cur && s.start - cur.end <= 60_000) cur.end = s.end;
    else if (active(s)) { cur = { start: s.start, end: s.end }; streaks.push(cur); }
    else cur = null;
  }
  const firstUse = today.find((s) => s.sec > 0);
  const lastUse = [...today].reverse().find((s) => s.sec > 0);
  const last = data.day[data.day.length - 1];
  const fresh = last && now - last.end < 40 * 60_000;
  const open = streaks[streaks.length - 1];
  const onStreak = fresh && open && open.end === last.end;
  const state = !fresh ? 'unknown' : active(last) ? 'active' : 'away';

  const byDay = new Map();
  for (const s of data.week) {
    const k = dayKey(s.start + 12 * 3600_000); // daily buckets: label by their middle
    byDay.set(k, (byDay.get(k) || 0) + s.sec);
  }
  const week = [];
  for (let i = 6; i >= 0; i -= 1) {
    const ms = now - i * 86_400_000;
    const k = dayKey(ms);
    const sec = k === todayKey ? today.reduce((n, s) => n + s.sec, 0) : byDay.get(k);
    week.push({ date: k, label: local(ms).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }), activeMin: Math.round((sec || 0) / 60), breaks: k === todayKey ? Math.max(0, streaks.length - 1) : null, tracked: sec != null });
  }

  return {
    available: true,
    source: 'nexthink',
    device: deviceName,
    bootTime: null,
    trackingSince: null,
    sampledAt: iso(last?.end),
    now: {
      state,
      idleSec: null,
      continuousMin: onStreak ? Math.round((Math.min(now, open.end) - open.start) / 60_000) : 0,
      streakStart: onStreak ? iso(open.start) : null,
      awaySince: state === 'away' ? iso(open?.end || last.start) : null,
    },
    today: {
      activeMin: Math.round(today.reduce((n, s) => n + s.sec, 0) / 60),
      breaks: Math.max(0, streaks.length - 1),
      longestMin: Math.round(Math.max(0, ...streaks.map((s) => s.end - s.start)) / 60_000),
      firstActive: iso(firstUse?.start),
      lastActive: iso(lastUse?.end),
      lateMin: Math.round(late / 60),
      hourlyMin: hourly.map((s) => Math.round(s / 60)),
    },
    week,
    rules: { activeIdleSec: null, breakSec: SLOT_SEC - ACTIVE_SLOT_SEC, sampleSec: SLOT_SEC },
  };
}
