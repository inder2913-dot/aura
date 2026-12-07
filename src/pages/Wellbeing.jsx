import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { ErrorBox, Icon, PageHead, Spinner, useToast } from '../ui.jsx';

// #/wellbeing - screen time and breaks measured on the device Aura runs on (keyboard/mouse
// activity and screen lock, sampled every 30 s by the Aura API). Settings stay in this browser.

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
  const [s] = useSettings();
  const done = useRef({ streak: null, eyesAt: 0 });
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      let w;
      try { w = await api('/wellbeing'); } catch { return; }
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
    const t = setInterval(tick, 60_000);
    return () => { stop = true; clearInterval(t); };
  }, [s.interval, s.notify, s.chime, s.eyes]); // eslint-disable-line
  return null;
}

export default function Wellbeing() {
  const [w, setW] = useState(null);
  const [err, setErr] = useState(null);
  const [s, setS] = useSettings();
  const load = async () => {
    try { setW(await api('/wellbeing')); setErr(null); } catch (e) { setErr(e.message); }
  };
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, []);

  if (err && !w) return (<><Head /><ErrorBox error={err} onRetry={load} /></>);
  if (!w) return (<><Head /><Spinner label="Reading activity on this device…" /></>);
  if (!w.available) return (<><Head /><div className="card empty">Digital well-being isn't available here: {w.reason}</div></>);

  const t = w.today;
  const overdue = w.now.continuousMin >= s.interval;
  const stateLabel = { active: 'In use now', idle: 'Idle for a moment', away: 'Away (on a break)', locked: 'Locked (on a break)', unknown: 'Starting…' }[w.now.state];

  return (
    <>
      <Head device={w.device} state={w.now.state} stateLabel={stateLabel} />
      <section className="card">
        <div className="wb-tiles">
          <Tile icon="clock" label="Today's screen time" value={hm(t.activeMin)}
            sub={t.firstActive ? `First used at ${clock(t.firstActive)}` : 'No activity yet today'} />
          <Tile icon="laptop" label="Since your last break" value={w.now.state === 'active' || w.now.state === 'idle' ? hm(w.now.continuousMin) : '0m'}
            sub={overdue ? `Over your ${s.interval}-minute limit: take a break` : w.now.state === 'away' || w.now.state === 'locked' ? 'On a break now' : `Reminder at ${s.interval} minutes`}
            tone={overdue ? 'warn' : ''} />
          <Tile icon="cup" label="Breaks taken today" value={t.breaks}
            sub="Each time you were away 5+ minutes or locked the screen" />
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
          <Bars kind="days" items={w.week.map((d, i) => ({ v: d.activeMin, label: d.label, tip: d.tracked ? `${d.label} ${d.date.slice(5)} · ${hm(d.activeMin)} · ${d.breaks} break${d.breaks === 1 ? '' : 's'}` : `${d.label}: not tracked`, empty: !d.tracked, now: i === 6 }))}
            axis={(i) => w.week[i].label} />
        </section>
      </div>

      <div className="wb-grid">
        <section className="card">
          <div className="card-head"><h2>Break reminders</h2></div>
          <p className="muted">Remind me after this much use without a 5-minute break:</p>
          <div className="seg" role="radiogroup" aria-label="Reminder interval">
            {INTERVALS.map((m) => <button key={m} role="radio" aria-checked={s.interval === m} className={s.interval === m ? 'on' : ''} onClick={() => setS({ interval: m })}>{m} mins</button>)}
          </div>
          <Opt label="Desktop notifications" sub="A Windows notification when it's time for a break" checked={s.notify}
            onChange={async (v) => { if (v && 'Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch {} } setS({ notify: v }); }} />
          <Opt label="Gentle chime" sub="A soft sound with the reminder" checked={s.chime} onChange={(v) => setS({ chime: v })} />
          <Opt label="20-20-20 eye reminders" sub="Every 20 minutes of use, a nudge to look away" checked={s.eyes} onChange={(v) => setS({ eyes: v })} />
          <p className="muted" style={{ fontSize: 13 }}>Reminders work while Aura is open (a tab or the installed app can stay in the background).</p>
        </section>
        <EyeReset />
      </div>

      <p className="wb-foot"><Icon name="shield" size={16} /> Measured on <b>{w.device}</b> from keyboard/mouse activity and screen lock, checked every {w.rules.sampleSec} seconds. 5+ minutes away or a locked screen counts as a break. No apps, windows or keystrokes are recorded, and the data stays on this device. Tracking since {clock(w.trackingSince)} today{w.bootTime ? ` · device started ${new Date(w.bootTime).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}.</p>
    </>
  );
}

const Head = ({ device, state, stateLabel }) => (
  <PageHead title="Digital well-being" sub={device ? `Your screen time and breaks on ${device}.` : 'Your screen time and breaks on this device.'} source="This device">
    {state && <span className={`wb-state ${state}`}><span className="dot" />{stateLabel}</span>}
  </PageHead>
);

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
