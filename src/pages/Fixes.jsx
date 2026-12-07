import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Badge, Icon, Loadable, NotConnected, PageHead, ago, useApi, useToast } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { useDevicePicker } from './shared.jsx';
import { History, OPEN, TONE, useHistory } from '../history.jsx';

// #/fixes/intune (Intune Remediations) or #/fixes/nexthink (Nexthink remote actions). Intune first.
const SOURCES = {
  intune: { label: 'Intune', name: 'Intune Remediations' },
  nexthink: { label: 'Nexthink', name: 'Nexthink Remote Actions' },
};

export default function Fixes({ arg }) {
  const { cfg } = useApp();
  const src = SOURCES[arg] ? arg : 'intune';
  const { device, picker, notice, q: dq } = useDevicePicker();
  const connected = cfg.integrations[src] !== 'off';
  return (
    <>
      <PageHead title={`Self-heal fixes · ${SOURCES[src].label}`} sub={`Proven fixes you can run yourself${device ? ` on ${device.name}` : ''}. No ticket needed.`} source={SOURCES[src].name}>{picker}</PageHead>
      {notice}
      {!connected ? <NotConnected system={src === 'intune' ? 'Microsoft Intune' : 'Nexthink'} />
        : dq.notConnected || !dq.data ? <Loadable q={dq}>{() => null}</Loadable>
        : !device ? <div className="card empty">No managed device found.</div>
        : src === 'intune' ? <IntuneFixes device={device} /> : <NexthinkFixes device={device} />}
    </>
  );
}

// ---- Intune Remediations ----------------------------------------------------
const status = (r) => {
  if (r.remediation === 'remediated' || r.remediation === 'success') return ['good', 'Fixed automatically'];
  if (r.detection === 'success') return ['good', 'No issue found'];
  if (r.detection === 'fail') return ['warn', 'Issue detected'];
  return ['neutral', 'Not run yet'];
};

function IntuneFixes({ device }) {
  const q = useApi(`/devices/${device.id}/remediations`);
  const [n, setN] = useState(0);
  const hist = useHistory({ types: 'intune_fix', device: device.id }, [n]);
  // A fix already sent and still waiting on the device (from Aura's history), so the button stays
  // "Running" across reloads. When one finishes, reload the list so its badge and "last run" update.
  const running = {};
  for (const e of hist.data?.items || []) if (OPEN.has(e.status) && e.meta?.scriptId && !running[e.meta.scriptId]) running[e.meta.scriptId] = e;
  const runningKey = Object.keys(running).sort().join(',');
  const [prevKey, setPrevKey] = useState(runningKey);
  useEffect(() => {
    if (runningKey !== prevKey) { if (prevKey.split(',').some((id) => id && !running[id])) q.reload(); setPrevKey(runningKey); }
  }, [runningKey]); // eslint-disable-line
  return (
    <>
      <Loadable q={q} label="Loading fixes…">
        {(rows) => rows.length === 0
          ? <div className="card empty">No fixes are available for {device.name} yet. IT assigns them in Intune (Scripts and remediations), and they appear here after the device next checks in.</div>
          : <div className="fix-list">{rows.map((r) => <IntuneFixRow key={r.id} r={r} deviceId={device.id} deviceName={device.name} running={running[r.id]} onSent={() => setN((x) => x + 1)} />)}</div>}
      </Loadable>
      <History q={hist} title={`Fixes you ran on ${device.name}`} empty="You haven't run any Intune fixes from Aura on this device yet." hideDevice />
    </>
  );
}

function IntuneFixRow({ r, deviceId, deviceName, running, onSent }) {
  const toast = useToast();
  const [state, setState] = useState('idle');
  const [tone, label] = status(r);
  // Once Aura's history has the run, it decides the button (survives reloads); 'sent' covers the gap.
  useEffect(() => { if (running && state === 'sent') setState('idle'); }, [running]); // eslint-disable-line
  const run = async () => {
    setState('busy');
    try { toast((await api(`/devices/${deviceId}/remediations/${r.id}/run`, { method: 'POST', body: { name: r.name, deviceName } })).message); setState('sent'); onSent?.(); }
    catch (e) { toast(e.message, 'bad'); setState('idle'); }
  };
  const pending = running || state === 'sent';
  return (
    <FixCard name={r.name} description={r.description} meta={<><Badge tone={running ? 'info' : tone}>{running ? running.statusText || 'Running' : label}</Badge><span>{running ? `Sent ${ago(running.createdAt)}` : `Last run ${ago(r.lastRun)}`}</span></>}>
      <button className={`btn ${pending ? 'ghost' : 'primary'}`} onClick={run} disabled={state === 'busy' || !!pending} title={pending ? 'Already sent. Waiting for your device to run it.' : undefined}>
        {state === 'busy' ? 'Sending…' : pending ? <><Icon name="sync" size={16} /> Running…</> : 'Run fix'}
      </button>
    </FixCard>
  );
}

// ---- Nexthink remote actions ------------------------------------------------
function NexthinkFixes({ device }) {
  const actions = useApi('/health-actions');
  const [n, setN] = useState(0); // refresh "last run" after a fix finishes
  const health = useApi(`/health/${encodeURIComponent(device.name)}${n ? `?fresh=1&n=${n}` : ''}`);
  const [h, setH] = useState(0);
  const hist = useHistory({ types: 'nexthink_fix', device: device.name }, [n, h]);
  const recent = health.data?.recentFixes || [];
  const bare = (id) => String(id || '').replace(/^#/, '');
  // Last run: from Aura's own history (by action ID), else from Nexthink by name.
  const lastRun = (a) => {
    const e = (hist.data?.items || []).find((x) => bare(x.meta?.actionId) === bare(a.id));
    if (e) return { status: e.statusText || e.status, time: e.createdAt, tone: TONE[e.status], open: OPEN.has(e.status) };
    return recent.find((f) => f.name === a.name);
  };
  if (health.data && !health.data.found) return <div className="card empty">{device.name} isn't reporting to Nexthink yet. The Nexthink Collector must be installed on it.</div>;
  return (
    <>
      <Loadable q={actions} label="Loading fixes…">
        {(list) => list.length === 0
          ? <div className="card empty">No Nexthink fixes are offered yet. IT chooses them in Aura's settings (NEXTHINK_REMOTE_ACTIONS); each must be enabled for API use in Nexthink.</div>
          : <div className="fix-list">{list.map((a) => <NexthinkFixRow key={a.id} a={a} device={device} last={lastRun(a)} onStart={() => setH((x) => x + 1)} onDone={() => setN((x) => x + 1)} />)}</div>}
      </Loadable>
      <History q={hist} title={`Fixes you ran on ${device.name}`} empty="You haven't run any Nexthink fixes from Aura on this device yet." hideDevice />
    </>
  );
}

function NexthinkFixRow({ a, device, last, onStart, onDone }) {
  const { state, run } = useNexthinkFix(a, device, onDone, onStart);
  const tone = !last ? 'neutral' : last.tone ? last.tone : /success|complet/i.test(last.status) ? 'good' : /fail|error|expire|cancel/i.test(last.status) ? 'warn' : 'neutral';
  return (
    <FixCard name={a.name} description={a.description} meta={last ? <><Badge tone={tone}>{last.status}</Badge><span>Last run {ago(last.time)}</span></> : <Badge tone="neutral">Not run yet</Badge>}>
      <button className={`btn ${state === 'done' || (state === 'idle' && last?.open) ? 'ghost' : 'primary'}`} onClick={run} disabled={state === 'busy' || state === 'running' || state === 'waiting' || (state === 'idle' && !!last?.open)}>
        {state === 'busy' ? 'Starting…' : state === 'running' || (state === 'idle' && last?.open) ? 'Running…' : state === 'waiting' ? 'Waiting for you…' : state === 'done' ? <><Icon name="check" size={16} /> Done</> : 'Run fix'}
      </button>
    </FixCard>
  );
}

// Starts a Nexthink remote action and follows it until it finishes (up to ~3 minutes).
// Also used by the Quick fixes on Device health → Nexthink.
export function useNexthinkFix(a, device, onDone, onStart) {
  const toast = useToast();
  const [state, setState] = useState('idle'); // idle | busy | running | waiting (on the user) | done
  const [req, setReq] = useState(null);
  const base = `/health/${encodeURIComponent(device.name)}/actions`;
  const run = async () => {
    setState('busy');
    try {
      const r = await api(base, { method: 'POST', body: { actionId: a.id } });
      toast(r.message);
      onStart?.();
      if (r.requestId) { setReq(r.requestId); setState('running'); } else setState('done');
    } catch (e) { toast(e.message, 'bad'); setState('idle'); }
  };
  useEffect(() => {
    if ((state !== 'running' && state !== 'waiting') || !req) return;
    let tries = 0;
    const t = setInterval(async () => {
      tries += 1;
      try {
        const r = await api(`${base}/${encodeURIComponent(req)}`);
        if (/success|complet/.test(r.status)) { clearInterval(t); setState('done'); toast(`${a.name}: done`); onDone?.(); }
        else if (/fail|error|expire|cancel/.test(r.status)) { clearInterval(t); setState('idle'); toast(`${a.name}: ${r.details || r.status}`, 'bad'); onDone?.(); }
        // The action is asking the person at the device to confirm (e.g. close the app first).
        else if (/waiting_on_user/.test(r.status) && state === 'running') { clearInterval(t); setState('waiting'); toast(`${a.name}: check your screen. Nexthink is asking you to confirm before it continues.`); }
      } catch { /* keep waiting */ }
      if (tries >= 72) { clearInterval(t); setState('idle'); toast(`${a.name} is still ${state === 'waiting' ? 'waiting for you to answer on your device' : 'running'}. Its result will appear under the fixes you ran.`); onDone?.(); }
    }, 5000);
    return () => clearInterval(t);
  }, [state, req]); // eslint-disable-line
  return { state, run };
}

const FixCard = ({ name, description, meta, children }) => (
  <section className="card fix">
    <span className="fix-icon"><Icon name="wrench" size={20} /></span>
    <div className="fix-body">
      <h3>{name}</h3>
      {description && <p className="muted">{description}</p>}
      <div className="meta">{meta}</div>
    </div>
    {children}
  </section>
);
