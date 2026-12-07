import { useEffect, useRef, useState } from 'react';
import { Icon, Modal } from './ui.jsx';

// Internet speed test, run from the user's browser against Cloudflare's public speed test
// service (speed.cloudflare.com), so it measures this device's connection.
// Latency: 12 tiny requests (median + jitter). Download: 4 parallel streams for ~8 s.
// Upload: 3 parallel streams for ~6 s. Results stay in this browser (last 5 runs).
const CF = 'https://speed.cloudflare.com';
const KEY = 'aura.speedtests';
const now = () => performance.now();
const mbps = (bytes, ms) => (ms > 0 ? (bytes * 8) / (ms / 1000) / 1e6 : 0);
const fmt = (v) => (v == null ? '–' : v >= 100 ? Math.round(v) : v.toFixed(1));
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

async function latency(signal) {
  const times = [];
  for (let i = 0; i < 12; i++) {
    const t = now();
    await (await fetch(`${CF}/__down?bytes=0&r=${Math.random()}`, { cache: 'no-store', signal })).text();
    times.push(now() - t);
  }
  times.shift(); // first request includes connection setup
  const jitter = times.slice(1).reduce((a, t, i) => a + Math.abs(t - times[i]), 0) / (times.length - 1);
  return { ping: median(times), jitter };
}

async function download(signal, onRate, { ms = 8000, streams = 4 } = {}) {
  let bytes = 0;
  const t0 = now();
  const stop = new AbortController();
  signal.addEventListener('abort', () => stop.abort());
  const timer = setTimeout(() => stop.abort(), ms);
  const tick = setInterval(() => onRate(mbps(bytes, now() - t0)), 250);
  const one = async () => {
    while (!stop.signal.aborted) {
      const r = await fetch(`${CF}/__down?bytes=25000000&r=${Math.random()}`, { cache: 'no-store', signal: stop.signal });
      const rd = r.body.getReader();
      for (;;) { const { done, value } = await rd.read(); if (done) break; bytes += value.byteLength; }
    }
  };
  await Promise.all(Array.from({ length: streams }, () => one().catch(() => {})));
  clearTimeout(timer); clearInterval(tick);
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  return mbps(bytes, now() - t0);
}

async function upload(signal, onRate, { ms = 6000, streams = 3 } = {}) {
  const chunk = new Uint8Array(4_000_000);
  let bytes = 0;
  const t0 = now();
  const tick = setInterval(() => onRate(mbps(bytes, now() - t0)), 250);
  const one = async () => {
    while (now() - t0 < ms && !signal.aborted) {
      await (await fetch(`${CF}/__up?r=${Math.random()}`, { method: 'POST', body: chunk, cache: 'no-store', signal })).text();
      bytes += chunk.byteLength;
    }
  };
  await Promise.all(Array.from({ length: streams }, () => one().catch(() => {})));
  clearInterval(tick);
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  return mbps(bytes, now() - t0);
}

const verdict = (r) => {
  if (r.down >= 50 && r.ping < 80) return ['good', 'Great for video calls, large downloads and remote desktop.'];
  if (r.down >= 15 && r.ping < 150) return ['ok', 'Fine for Teams calls and everyday work. Big downloads may be slow.'];
  return ['bad', 'Slow. Video calls may freeze. Try moving closer to the Wi-Fi router, or use a cable.'];
};

export default function SpeedTest() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn ghost sm" onClick={() => setOpen(true)} title="Test your internet speed"><Icon name="gauge" size={16} /> Speed test</button>
      {open && <SpeedTestDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function SpeedTestDialog({ onClose }) {
  const [phase, setPhase] = useState('idle'); // idle | ping | down | up | done | error
  const [live, setLive] = useState(null);
  const [res, setRes] = useState({});
  const [err, setErr] = useState(null);
  const [past, setPast] = useState(() => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } });
  const ac = useRef(null);
  useEffect(() => () => ac.current?.abort(), []);

  const run = async () => {
    ac.current?.abort();
    const a = (ac.current = new AbortController());
    setErr(null); setRes({}); setLive(null);
    try {
      const meta = await fetch(`${CF}/meta`, { signal: a.signal }).then((r) => r.json()).catch(() => ({}));
      setPhase('ping');
      const { ping, jitter } = await latency(a.signal);
      setRes((s) => ({ ...s, ping, jitter }));
      setPhase('down');
      const down = await download(a.signal, setLive);
      setRes((s) => ({ ...s, down })); setLive(null);
      setPhase('up');
      const up = await upload(a.signal, setLive);
      const final = { at: new Date().toISOString(), ping, jitter, down, up, isp: meta.asOrganization || null, city: meta.city || null, server: meta.colo || null };
      setRes(final); setLive(null); setPhase('done');
      const next = [final, ...past].slice(0, 5);
      setPast(next);
      try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
    } catch (e) {
      if (e.name === 'AbortError') return;
      setErr("The speed test couldn't reach the test server. Check that you're online, or that your network allows speed.cloudflare.com.");
      setPhase('error');
    }
  };
  const cancel = () => { ac.current?.abort(); setPhase('idle'); setLive(null); };
  const busy = ['ping', 'down', 'up'].includes(phase);
  const [tone, advice] = phase === 'done' ? verdict(res) : [];
  const label = { ping: 'Checking response time…', down: 'Testing download…', up: 'Testing upload…' }[phase];

  return (
    <Modal title="Internet speed test" onClose={() => { cancel(); onClose(); }}>
      <div className="speed">
        <div className="speed-main">
          <b>{busy && live != null ? fmt(live) : phase === 'done' ? fmt(res.down) : '–'}</b>
          <span>{busy ? (phase === 'up' ? 'Mbps upload' : phase === 'down' ? 'Mbps download' : label) : 'Mbps download'}</span>
          {busy && <small className="muted">{label}</small>}
        </div>
        <div className="speed-tiles">
          <div className={phase === 'down' ? 'on' : ''}><small>Download</small><b>{fmt(res.down)}</b><em>Mbps</em></div>
          <div className={phase === 'up' ? 'on' : ''}><small>Upload</small><b>{fmt(res.up)}</b><em>Mbps</em></div>
          <div className={phase === 'ping' ? 'on' : ''}><small>Ping</small><b>{res.ping == null ? '–' : Math.round(res.ping)}</b><em>ms</em></div>
          <div className={phase === 'ping' ? 'on' : ''}><small>Jitter</small><b>{res.jitter == null ? '–' : Math.round(res.jitter)}</b><em>ms</em></div>
        </div>
        {phase === 'done' && (
          <>
            <p className={`speed-verdict ${tone}`}><Icon name={tone === 'bad' ? 'alert' : 'check'} size={16} /> {advice}</p>
            {(res.isp || res.city) && <p className="muted speed-meta">{[res.isp, res.city && `near ${res.city}`, res.server && `test server ${res.server}`].filter(Boolean).join(' · ')}</p>}
          </>
        )}
        {err && <p className="form-error">{err}</p>}
        <div className="form-actions">
          {busy ? <button className="btn ghost" onClick={cancel}>Stop</button> : <button className="btn primary" onClick={run}><Icon name="gauge" size={16} /> {phase === 'done' || phase === 'error' ? 'Run again' : 'Start test'}</button>}
        </div>
        {past.length > 0 && (
          <div className="speed-past">
            <small className="muted">Recent tests on this browser</small>
            <table className="table">
              <thead><tr><th>When</th><th>Down</th><th>Up</th><th>Ping</th><th>Jitter</th></tr></thead>
              <tbody>{past.map((p) => (
                <tr key={p.at}><td>{new Date(p.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td><td>{fmt(p.down)} Mbps</td><td>{fmt(p.up)} Mbps</td><td>{Math.round(p.ping)} ms</td><td>{p.jitter == null ? '–' : `${Math.round(p.jitter)} ms`}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <p className="muted speed-note">Runs from your browser against Cloudflare's speed test service and uses about 50–200 MB of data.</p>
      </div>
    </Modal>
  );
}
