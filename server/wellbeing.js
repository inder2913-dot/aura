// Digital well-being: real screen-time data from the Windows device the Aura API runs on.
//
// A small PowerShell sampler (started with the API, Windows only) reports every 30 s:
//   - seconds since the last keyboard/mouse input (GetLastInputInfo), and
//   - whether the screen is locked (the lock screen process LogonUI is running).
// From that Aura counts, per day: active screen time, the current unbroken stretch,
// breaks (5+ minutes away or locked), the longest stretch, time per hour, and late use.
//
// Privacy: only activity timing is recorded (no apps, windows, keys or content). It is
// stored on this device in %LOCALAPPDATA%\HexawareAura\wellbeing.json (14 days kept),
// outside the project folder so writes don't restart the dev server.
// The API serves it only to a browser on this same machine (see /api/wellbeing).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const ACTIVE_IDLE_SEC = 60; // input within the last minute counts as "using the device"
export const BREAK_SEC = 300; // 5+ minutes away (or locked) is a break
const SAMPLE_SEC = 30;
const KEEP_DAYS = 14;

const DIR = process.env.AURA_DATA_DIR
  || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'HexawareAura');
const FILE = path.join(DIR, 'wellbeing.json');

let data = { days: {} };
let live = { started: null, boot: null, lastSample: null, idle: null, locked: null, streakStart: null, lastActive: null, awaySince: null, error: null };
let child = null;
let saveTimer = null;

const dayKey = (d) => d.toLocaleDateString('sv'); // YYYY-MM-DD in local time
const blankDay = () => ({ active: 0, breaks: 0, longest: 0, first: null, last: null, trackedFrom: null, hourly: Array(24).fill(0), late: 0 });

function load() {
  try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (!data.days) data = { days: {} }; } catch { data = { days: {} }; }
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const keep = Object.keys(data.days).sort().slice(-KEEP_DAYS);
      data.days = Object.fromEntries(keep.map((k) => [k, data.days[k]]));
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(data));
      fs.renameSync(`${FILE}.tmp`, FILE);
    } catch (e) { console.error(`[wellbeing] could not save: ${e.message}`); }
  }, 1000);
}

function day(d) {
  const k = dayKey(d);
  data.days[k] ||= blankDay();
  return data.days[k];
}

const closeStreak = () => {
  if (live.streakStart && live.lastActive) {
    const len = (live.lastActive - live.streakStart) / 1000;
    const dd = day(live.lastActive);
    dd.longest = Math.max(dd.longest, Math.round(len));
  }
  live.streakStart = null;
};

// One sample: { idle: seconds since last input, locked: bool } observed at time `t`.
export function ingest({ idle, locked }, t = new Date()) {
  const prev = live.lastSample;
  // Time covered by this sample: the gap since the last one, capped (sleep/hibernate
  // gaps are not counted as use).
  const gap = prev ? (t - prev) / 1000 : SAMPLE_SEC;
  const dt = Math.min(Math.max(gap, 0), SAMPLE_SEC * 3);
  live.lastSample = t;
  live.idle = idle;
  live.locked = !!locked;
  const d = day(t);
  d.trackedFrom ||= t.toISOString();

  // A long gap with no samples (device asleep, API stopped) is time away.
  if (prev && gap >= BREAK_SEC) { closeStreak(); live.awaySince ||= prev; }

  const active = !locked && idle < ACTIVE_IDLE_SEC;
  if (active) {
    if (live.awaySince && (t - live.awaySince) / 1000 >= BREAK_SEC) day(t).breaks += 1;
    live.awaySince = null;
    live.streakStart ||= new Date(t - Math.min(idle, dt) * 1000);
    live.lastActive = t;
    d.active += dt;
    d.hourly[t.getHours()] += dt;
    if (t.getHours() >= 21 || t.getHours() < 6) d.late += dt;
    d.first ||= t.toISOString();
    d.last = t.toISOString();
  } else {
    const awayFrom = locked ? t : new Date(t - idle * 1000);
    if (locked || idle >= BREAK_SEC) {
      closeStreak();
      live.awaySince ||= awayFrom;
    }
  }
  if (live.streakStart && live.lastActive) d.longest = Math.max(d.longest, Math.round((live.lastActive - live.streakStart) / 1000));
  save();
}

export function summary(now = new Date()) {
  const today = data.days[dayKey(now)] || blankDay();
  const continuous = live.streakStart && live.lastActive && !live.locked && (live.idle ?? 0) < BREAK_SEC
    ? Math.round((now - live.streakStart) / 1000) : 0;
  const state = live.lastSample == null ? 'unknown' : live.locked ? 'locked' : (live.idle ?? 0) >= BREAK_SEC ? 'away' : (live.idle ?? 0) >= ACTIVE_IDLE_SEC ? 'idle' : 'active';
  const week = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(now); d.setDate(d.getDate() - i);
    const k = dayKey(d);
    const x = data.days[k];
    week.push({ date: k, label: d.toLocaleDateString([], { weekday: 'short' }), activeMin: x ? Math.round(x.active / 60) : 0, breaks: x?.breaks || 0, tracked: !!x });
  }
  return {
    available: true,
    device: os.hostname(),
    bootTime: live.boot,
    trackingSince: today.trackedFrom,
    sampledAt: live.lastSample?.toISOString() || null,
    now: { state, idleSec: live.idle, continuousMin: Math.round(continuous / 60), streakStart: live.streakStart?.toISOString() || null, awaySince: live.awaySince?.toISOString() || null },
    today: {
      activeMin: Math.round(today.active / 60),
      breaks: today.breaks,
      longestMin: Math.round(today.longest / 60),
      firstActive: today.first,
      lastActive: today.last,
      lateMin: Math.round(today.late / 60),
      hourlyMin: today.hourly.map((s) => Math.round(s / 60)),
    },
    week,
    rules: { activeIdleSec: ACTIVE_IDLE_SEC, breakSec: BREAK_SEC, sampleSec: SAMPLE_SEC },
  };
}

// PowerShell sampler. Exits by itself when the API process is gone (e.g. dev restarts).
const sampler = (parentPid) => `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class AuraIdle {
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  public static uint IdleMs() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); GetLastInputInfo(ref i); return unchecked((uint)Environment.TickCount - i.dwTime); }
}
'@
$boot = ''
try { $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o') } catch {}
while ($true) {
  if (-not (Get-Process -Id ${parentPid} -ErrorAction SilentlyContinue)) { exit }
  $locked = [bool](Get-Process -Name LogonUI -ErrorAction SilentlyContinue)
  $idle = [math]::Round([AuraIdle]::IdleMs() / 1000)
  [Console]::Out.WriteLine((@{ idle = $idle; locked = $locked; boot = $boot } | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  Start-Sleep -Seconds ${SAMPLE_SEC}
}`;

let loaded = false;
export function start() {
  if (child) return;
  if (!loaded) { load(); loaded = true; }
  if (process.platform !== 'win32') { live.error = 'Digital well-being needs Windows.'; return; }
  live.started = new Date();
  const encoded = Buffer.from(sampler(process.pid), 'utf16le').toString('base64');
  child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      try {
        const s = JSON.parse(line);
        if (s.boot) live.boot = s.boot;
        ingest({ idle: Number(s.idle) || 0, locked: !!s.locked });
        live.error = null;
      } catch { /* ignore a bad line */ }
    }
  });
  // PowerShell writes progress records to stderr as CLIXML; only real errors are logged.
  child.stderr.on('data', (c) => {
    const m = c.toString().trim();
    if (!m || /^#< CLIXML|^<Objs\b/.test(m) || /<Obj S="progress"/.test(m)) return;
    console.error(`[wellbeing] ${m.slice(0, 300)}`);
  });
  child.on('exit', (code) => {
    child = null;
    live.error = `The activity sampler stopped (code ${code}).`;
    setTimeout(start, 60_000).unref?.(); // try again in a minute
  });
  const stop = () => { try { child?.kill(); } catch {} };
  process.once('exit', stop);
  console.log(`[wellbeing] tracking screen activity on ${os.hostname()} (stored in ${FILE})`);
}

export const status = () => ({ running: !!child, error: live.error });
