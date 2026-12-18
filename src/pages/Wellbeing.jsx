import { useEffect, useRef, useState } from 'react';
import { useApp } from '../App.jsx';
import { api } from '../api.js';
import { ErrorBox, Icon, Modal, NotConnected, PageHead, Spinner, useToast } from '../ui.jsx';
import { useDevicePicker } from './shared.jsx';

// #/wellbeing - "Take a break": screen time, breaks and break reminders.
// Where the numbers come from:
//  - Aura hosted (Render): Nexthink's record of keyboard/mouse activity on the user's own PC
//    (session.events user_interaction_time, per 15 minutes), for the device picked here.
//  - Aura running on the PC itself (local/lab): the on-device tracker (activity + screen lock,
//    every 30 s). Settings stay in this browser.
const tz = () => new Date().getTimezoneOffset();
const wbPath = (hosted, deviceName) => (!hosted ? '/wellbeing' : deviceName ? `/wellbeing?device=${encodeURIComponent(deviceName)}&tz=${tz()}` : null);

const SETTINGS_KEY = 'aura.wellbeing';
const DEFAULTS = { interval: 45, notify: true, chime: true, eyes: false };
const INTERVALS = [20, 45, 60, 90];

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
}
function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* storage blocked: keep in memory */ }
  window.dispatchEvent(new Event('aura-wellbeing-settings'));
}
function useSettings() {
  const [s, set] = useState(loadSettings);
  useEffect(() => {
    const h = () => set(loadSettings());
    window.addEventListener('aura-wellbeing-settings', h);
    return () => window.removeEventListener('aura-wellbeing-settings', h);
  }, []);
  return [s, (patch) => { const next = { ...s, ...patch }; set(next); saveSettings(next); }];
}

const hm = (min) => (min == null ? '—' : min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`);
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—');

function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [523.25, 659.25, 783.99].forEach((f, i) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t = ctx.currentTime + i * 0.18;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 1);
    });
    setTimeout(() => ctx.close(), 1800);
  } catch { /* audio not available */ }
}

function notify(title, body) {
  try {
    if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, icon: '/aura.svg', tag: 'aura-break' });
  } catch { /* notifications not available */ }
}

// Runs app-wide (mounted in App.jsx): checks the device every minute and reminds the user
// once per unbroken stretch that reaches their interval (and every 20 min for eye breaks).
export function BreakReminder() {
  const toast = useToast();
  const { cfg } = useApp();
  const hosted = cfg.local === false;
  const [s] = useSettings();
  const done = useRef({ streak: null, eyesAt: 0, device: null });
  useEffect(() => {
    if (hosted && cfg.integrations?.nexthink !== 'live') return undefined;
    let stop = false;
    const tick = async () => {
      let w;
      try {
        if (hosted && !done.current.device) {
          const devs = await api('/devices');
          done.current.device = (devs.find((d) => d.current) || devs.find((d) => /windows/i.test(d.os)) || devs[0])?.name || null;
        }
        const path = wbPath(hosted, done.current.device);
        if (!path) return;
        w = await api(path);
      } catch { return; }
      if (stop || !w?.available || w.now.state !== 'active') return;
      const mins = w.now.continuousMin;
      if (mins >= s.interval && done.current.streak !== w.now.streakStart) {
        done.current.streak = w.now.streakStart;
        const msg = `You've been on your device for ${hm(mins)} without a break. Stand up, stretch and rest your eyes for a few minutes.`;
        toast(msg);
        if (s.notify) notify('Time for a break', msg);
        if (s.chime) chime();
      } else if (s.eyes && mins >= 20 && Date.now() - done.current.eyesAt > 20 * 60_000) {
        done.current.eyesAt = Date.now();
        toast('20-20-20: look at something 20 feet away for 20 seconds.');
        if (s.notify) notify('Rest your eyes', 'Look at something 20 feet (6 m) away for 20 seconds.');
      }
    };
    tick();
    // Nexthink data changes every 15 minutes; the on-device tracker every 30 seconds.
    const t = setInterval(tick, hosted ? 5 * 60_000 : 60_000);
    return () => { stop = true; clearInterval(t); };
  }, [s.interval, s.notify, s.chime, s.eyes, hosted, cfg.integrations?.nexthink]); // eslint-disable-line
  return null;
}

export default function Wellbeing() {
  const { cfg } = useApp();
  const hosted = cfg.local === false;
  const dp = useDevicePicker();
  const path = wbPath(hosted, dp.device?.name);
  const [w, setW] = useState(null);
  const [err, setErr] = useState(null);
  const [notConnected, setNotConnected] = useState(null);
  const [s, setS] = useSettings();
  const [breakOpen, setBreakOpen] = useState(false);
  const load = async () => {
    if (!path) return;
    try { setW(await api(path)); setErr(null); setNotConnected(null); } catch (e) { setErr(e.message); setNotConnected(e.notConnected || null); }
  };
  useEffect(() => { setW(null); load(); const t = setInterval(load, hosted ? 5 * 60_000 : 30_000); return () => clearInterval(t); }, [path]); // eslint-disable-line

  const head = <Head hosted={hosted} device={w?.device} state={w?.now?.state} stateLabel={w && labelFor(w)} picker={hosted ? dp.picker : null} onBreak={() => setBreakOpen(true)} />;
  const guided = breakOpen && <GuidedBreak onClose={() => setBreakOpen(false)} />;
  if (notConnected) return (<>{head}<NotConnected system={notConnected} />{guided}</>);
  if (hosted && dp.q.notConnected) return (<>{head}<NotConnected system={dp.q.notConnected} />{guided}</>);
  if (hosted && dp.q.data && !dp.device) return (<>{head}<div className="card empty">No managed device found for you, so there's no screen time to show.</div>{guided}</>);
  if (err && !w) return (<>{head}<ErrorBox error={err} onRetry={load} />{guided}</>);
  if (!w) return (<>{head}<Spinner label={hosted ? 'Reading your screen time from Nexthink…' : 'Reading activity on this device…'} />{guided}</>);
  if (!w.available) return (<>{head}<div className="card empty">Screen time isn't available yet: {w.reason}.</div><BreakCard onStart={() => setBreakOpen(true)} />{guided}</>);

  const t = w.today;
  const nx = w.source === 'nexthink';
  const overdue = w.now.continuousMin >= s.interval;

  return (
    <>
      {head}
      {overdue && (w.now.state === 'active' || w.now.state === 'idle') && (
        <div className="notice wb-nudge" role="status"><Icon name="cup" /><p>You've been working for <b>{hm(w.now.continuousMin)}</b> without a proper break. A few minutes away from the screen helps your eyes, back and focus.</p><button className="btn primary sm" onClick={() => setBreakOpen(true)}>Take a break now</button></div>
      )}
      <section className="card">
        <div className="wb-tiles">
          <Tile icon="clock" label="Today's screen time" value={hm(t.activeMin)}
            sub={t.firstActive ? `First used at ${clock(t.firstActive)}` : 'No activity yet today'} />
          <Tile icon="laptop" label="Since your last break" value={w.now.state === 'active' || w.now.state === 'idle' ? hm(w.now.continuousMin) : '0m'}
            sub={overdue ? `Over your ${s.interval}-minute limit: take a break` : w.now.state === 'away' || w.now.state === 'locked' ? 'On a break now' : `Reminder at ${s.interval} minutes`}
            tone={overdue ? 'warn' : ''} />
          <Tile icon="cup" label="Breaks taken today" value={t.breaks}
            sub={nx ? 'Each time you were away from your PC for 10+ minutes' : 'Each time you were away 5+ minutes or locked the screen'} />
          <Tile icon="pulse" label="Longest stretch today" value={hm(t.longestMin)}
            sub={t.lateMin ? `${hm(t.lateMin)} after 9 PM` : 'No late-night use today'} />
        </div>
      </section>

      <div className="wb-grid">
        <section className="card">
          <div className="card-head"><h2>Screen time by hour</h2><span className="muted">Today</span></div>
          <Bars kind="hours" items={t.hourlyMin.map((m, h) => ({ v: m, label: `${String(h).padStart(2, '0')}:00`, tip: `${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00 · ${m} min`, now: h === new Date().getHours() }))} max={60}
            axis={(i) => (i % 3 === 0 ? String(i).padStart(2, '0') : '')} />
        </section>
        <section className="card">
          <div className="card-head"><h2>Last 7 days</h2><span className="muted">Screen time</span></div>
          <Bars kind="days" items={w.week.map((d, i) => ({ v: d.activeMin, label: d.label, tip: d.tracked ? `${d.label} ${d.date.slice(5)} · ${hm(d.activeMin)}${d.breaks != null ? ` · ${d.breaks} break${d.breaks === 1 ? '' : 's'}` : ''}` : `${d.label}: no data`, empty: !d.tracked, now: i === 6 }))}
            axis={(i) => w.week[i].label} />
        </section>
      </div>

      <div className="wb-grid">
        <section className="card">
          <div className="card-head"><h2>Break reminders</h2></div>
          <p className="muted">Remind me after this much use without a {nx ? '10' : '5'}-minute break:</p>
          <div className="seg" role="radiogroup" aria-label="Reminder interval">
            {INTERVALS.map((m) => <button key={m} role="radio" aria-checked={s.interval === m} className={s.interval === m ? 'on' : ''} onClick={() => setS({ interval: m })}>{m} mins</button>)}
          </div>
          <Opt label="Desktop notifications" sub="A Windows notification when it's time for a break" checked={s.notify}
            onChange={async (v) => { if (v && 'Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch {} } setS({ notify: v }); }} />
          <Opt label="Gentle chime" sub="A soft sound with the reminder" checked={s.chime} onChange={(v) => setS({ chime: v })} />
          <Opt label="20-20-20 eye reminders" sub="Every 20 minutes of use, a nudge to look away" checked={s.eyes} onChange={(v) => setS({ eyes: v })} />
          <p className="muted" style={{ fontSize: 13 }}>Reminders work while Aura is open (a tab or the installed app can stay in the background).</p>
        </section>
        <div className="wb-stack">
          <BreakCard onStart={() => setBreakOpen(true)} />
          <EyeReset />
        </div>
      </div>
      {guided}

      {nx ? (
        <p className="wb-foot"><Icon name="shield" size={16} /> <span>From Nexthink's record of keyboard and mouse activity on <b>{w.device}</b>, in 15-minute steps (a step with less than 5 minutes of use means you were away). It updates every 15 minutes or so{w.sampledAt ? `, last at ${clock(w.sampledAt)}` : ''}. Only activity time is used: no apps, windows or keystrokes.</span></p>
      ) : (
      <p className="wb-foot"><Icon name="shield" size={16} /> <span>Measured on <b>{w.device}</b> from keyboard/mouse activity and screen lock, checked every {w.rules.sampleSec} seconds. 5+ minutes away or a locked screen counts as a break. No apps, windows or keystrokes are recorded, and the data stays on this device. Tracking since {clock(w.trackingSince)} today{w.bootTime ? ` · device started ${new Date(w.bootTime).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}.</span></p>
      )}
    </>
  );
}

const labelFor = (w) => (w.available ? ({ active: 'In use now', idle: 'Idle for a moment', away: 'Away (on a break)', locked: 'Locked (on a break)', unknown: w.source === 'nexthink' ? 'No recent activity' : 'Starting…' })[w.now.state] : null);

const Head = ({ hosted, device, state, stateLabel, picker, onBreak }) => (
  <PageHead title="Take a break" sub={device ? `Your screen time and breaks on ${device}.` : 'Your screen time, breaks and reminders to step away.'} source={hosted ? 'Nexthink' : 'This device'}>
    {state && stateLabel && <span className={`wb-state ${state}`}><span className="dot" />{stateLabel}</span>}
    {picker}
    <button className="btn primary sm" onClick={onBreak}><Icon name="cup" size={16} /> Take a break now</button>
  </PageHead>
);

const BreakCard = ({ onStart }) => (
  <section className="card">
    <div className="card-head"><h2>Take a short break</h2><Icon name="cup" /></div>
    <p className="muted">A guided break: stand up, stretch, breathe and rest your eyes. Pick how long you have.</p>
    <button className="btn primary" onClick={onStart}><Icon name="stretch" size={16} /> Start a guided break</button>
  </section>
);

// Guided break: a countdown that walks through simple steps, then a chime.
const STEPS = [
  ['Stand up', 'Get up from your chair and roll your shoulders back a few times.'],
  ['Stretch', 'Reach both arms overhead, then gently lean left and right.'],
  ['Neck and wrists', 'Tilt your head slowly side to side. Circle your wrists both ways.'],
  ['Breathe', 'Breathe in for 4 counts, hold for 4, out for 6. Repeat a few times.'],
  ['Rest your eyes', 'Look out of a window or at something far away. Blink slowly.'],
  ['Move', 'Walk around, refill your water or step outside for a moment.'],
];
function GuidedBreak({ onClose }) {
  const [mins, setMins] = useState(null);
  const [left, setLeft] = useState(0);
  const total = (mins || 0) * 60;
  useEffect(() => {
    if (!mins || left <= 0) return undefined;
    const t = setTimeout(() => setLeft((x) => x - 1), 1000);
    return () => clearTimeout(t);
  }, [mins, left]);
  useEffect(() => { if (mins && left === 0) chime(); }, [left, mins]);
  const done = mins && left === 0;
  const step = mins && !done ? STEPS[Math.min(STEPS.length - 1, Math.floor(((total - left) / total) * STEPS.length))] : null;
  return (
    <Modal title="Take a break" onClose={onClose}>
      {!mins ? (
        <div className="gb-pick">
          <p className="muted">How long do you have? Step away from the screen and follow along.</p>
          <div className="gb-options">{[2, 5, 10].map((m) => <button key={m} className="btn ghost" onClick={() => { setMins(m); setLeft(m * 60); }}><b>{m}</b> minutes</button>)}</div>
        </div>
      ) : (
        <div className="gb-run">
          <div className="wb-ring gb-ring" style={{ '--p': done ? 100 : ((total - left) / total) * 100 }}><b>{done ? '✓' : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}</b></div>
          {done ? (<><h3>Break done. Welcome back!</h3><p className="muted">Nice work. Your next reminder starts from now.</p><button className="btn primary" onClick={onClose}>Back to work</button></>) : (
            <><h3>{step[0]}</h3><p className="muted gb-tip">{step[1]}</p><div className="card-actions"><button className="btn ghost sm" onClick={() => setLeft(0)}>Finish early</button></div></>
          )}
        </div>
      )}
    </Modal>
  );
}

const Tile = ({ icon, label, value, unit, sub, tone = '' }) => (
  <div className="wb-tile">
    <span className="wb-label">{label}<Icon name={icon} size={16} /></span>
    <span className="wb-value">{value}{unit && <small>{unit}</small>}</span>
    <span className={`wb-sub ${tone}`}>{sub}</span>
  </div>
);

function Bars({ kind, items, max, axis }) {
  const top = Math.max(max || 0, ...items.map((i) => i.v), 1);
  return (
    <>
      <div className={`wb-bars ${kind}`} role="img" aria-label={items.map((i) => i.tip).join('; ')}>
        {items.map((i, n) => (
          <div key={n} className={`wb-bar ${i.empty || !i.v ? 'empty' : ''} ${i.now ? 'now' : ''}`} tabIndex={0}>
            <span style={{ height: `${Math.max(2, (i.v / top) * 100)}%` }} />
            <em className="tip">{i.tip}</em>
          </div>
        ))}
      </div>
      <div className={`wb-axis ${kind}`}>{items.map((_, n) => <span key={n}>{axis(n)}</span>)}</div>
    </>
  );
}

const Opt = ({ label, sub, checked, onChange }) => (
  <label className="wb-opt"><span><b>{label}</b><small>{sub}</small></span><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /></label>
);

function EyeReset() {
  const [left, setLeft] = useState(null);
  useEffect(() => {
    if (left == null || left <= 0) return undefined;
    const t = setTimeout(() => setLeft((x) => x - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  useEffect(() => { if (left === 0) chime(); }, [left]);
  const running = left != null && left > 0;
  return (
    <section className="card">
      <div className="card-head"><h2>20-20-20 eye reset</h2><Icon name="eye" /></div>
      <div className="wb-eye">
        <div className="wb-ring" style={{ '--p': running ? ((20 - left) / 20) * 100 : left === 0 ? 100 : 0 }}><b>{running ? `${left}s` : left === 0 ? '✓' : '20s'}</b></div>
        <b>{running ? 'Look at something about 20 feet (6 m) away' : left === 0 ? 'Done. Your eyes thank you' : 'Ready for an eye rest'}</b>
        <span className="muted">Every 20 minutes, look at something 20 feet away for 20 seconds to relax your eye muscles.</span>
        <button className="btn primary" onClick={() => setLeft(20)} disabled={running}><Icon name="eye" size={16} /> {left === 0 ? 'Again' : 'Start 20-second countdown'}</button>
      </div>
    </section>
  );
}
