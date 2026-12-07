import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Badge, Icon, Loadable, NotConnected, PageHead, ago, useApi, useToast } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { useDevicePicker } from './shared.jsx';
import { bad, hint } from './Home.jsx';
import { useNexthinkFix } from './Fixes.jsx';

const SOURCES = {
  intune: { name: 'Microsoft Intune', key: 'intune' },
  nexthink: { name: 'Nexthink', key: 'nexthink' },
};

// #/health/intune or #/health/nexthink. Without a choice, Intune first.
export default function Health({ arg }) {
  const { cfg } = useApp();
  const src = SOURCES[arg] ? arg : 'intune';
  const { device, picker, notice, q: dq } = useDevicePicker();
  const [fresh, setFresh] = useState(0); // Re-check skips any server cache
  const connected = cfg.integrations[SOURCES[src].key] !== 'off';
  const path = !device || !connected ? null
    : src === 'intune' ? `/devices/${encodeURIComponent(device.id)}/health${fresh ? `?n=${fresh}` : ''}`
    : `/health/${encodeURIComponent(device.name)}${fresh ? `?fresh=1&n=${fresh}` : ''}`;
  const q = useApi(path);
  const actions = useApi(src === 'nexthink' && connected ? '/health-actions' : null);
  return (
    <>
      <PageHead title={`Device health · ${src === 'intune' ? 'Intune' : 'Nexthink'}`} sub="What's working well and what needs attention on your device." source={SOURCES[src].name}>
        {picker}
        {connected && <button className="btn ghost" onClick={() => setFresh((n) => n + 1)}><Icon name="sync" size={16} /> Re-check</button>}
      </PageHead>
      {notice}
      {!connected ? <NotConnected system={SOURCES[src].name} /> : !device ? <Loadable q={dq}>{() => <div className="card empty">No managed device found.</div>}</Loadable> : (
        <Loadable q={q} label={`Checking ${device.name}…`}>
          {(h) => !h.found
            ? <div className="card empty">{src === 'nexthink' ? "Nexthink hasn't seen this device yet. Make sure the Nexthink Collector is installed." : 'Intune has no health data for this device yet.'}</div>
            : <Report h={h} device={device} actions={src === 'nexthink' ? actions.data || [] : []} />}
        </Loadable>
      )}
    </>
  );
}

function Report({ h, device, actions }) {
  const issues = h.checks.filter(bad);
  const good = h.checks.filter((c) => !bad(c));
  const hasScore = h.dexScore !== undefined && h.dexScore !== null && h.dexScore !== '' && !Number.isNaN(Number(h.dexScore));
  const score = hasScore ? Number(h.dexScore) : null;
  // Without a DEX score, judge by the checks that came back.
  const tone = hasScore ? (score >= 8 ? 'good' : score >= 6 ? 'warn' : 'bad') : issues.length ? 'warn' : 'good';
  return (
    <>
      <section className="card score-card">
        <div className={`score-ring ${tone}`} style={{ '--p': hasScore ? `${(score / 10) * 100}%` : '0%' }}><b>{hasScore ? score.toFixed(1) : '–'}</b><small>{hasScore ? '/ 10' : 'no score'}</small></div>
        <div>
          <h2>{!hasScore && h.checks.length === 0 ? 'Nexthink sees your device' : tone === 'good' ? 'Your device is in great shape' : tone === 'warn' ? 'Your device is OK, with a few things to fix' : 'Your device needs attention'}</h2>
          <p className="muted">{hasScore ? `${h.scoreLabel || 'Digital experience score'} for ` : ''}{device.name} · last {h.source === 'intune' ? 'check-in' : 'seen'} {ago(h.lastSeen)}</p>
          <div className="meta">{good.length > 0 && <Badge tone="good">{good.length} healthy</Badge>}{issues.length > 0 && <Badge tone="warn">{issues.length} need attention</Badge>}{h.checks.length === 0 && <Badge>no measurements yet</Badge>}</div>
        </div>
      </section>
      <div className="grid-2">
        <section className="card">
          <h2 className="section-title warn"><Icon name="alert" /> Needs attention</h2>
          {issues.length === 0 ? <p className="muted">Nothing. 🎉</p> : <ul className="list">{issues.map((c) => <Check key={c.key} c={c} bad />)}</ul>}
        </section>
        <section className="card">
          <h2 className="section-title good"><Icon name="check" /> All good</h2>
          {good.length === 0 ? <p className="muted">No measurements yet.</p> : <ul className="list">{good.map((c) => <Check key={c.key} c={c} />)}</ul>}
        </section>
      </div>
      <div className="grid-2">
        {h.info?.length > 0 && (
          <section className="card">
            <h2>Device details</h2>
            <ul className="list">{h.info.map((i) => <li key={i.label} className="list-row"><span className="muted">{i.label}</span><span>{i.time ? new Date(i.value).toLocaleString() : i.value}</span></li>)}</ul>
          </section>
        )}
        {(h.crashes || h.systemCrashes || h.recentFixes) && <section className="card">
          <h2>Recent problems (7 days)</h2>
          {!h.crashes?.length && !h.systemCrashes?.length ? <p className="muted">No crashes recorded.</p> : (
            <ul className="list">
              {h.systemCrashes?.map((c, i) => <li key={`s${i}`} className="list-row"><span><b>System crash</b><small>{c.label}</small></span><span className="val warn">{ago(c.time)}</span></li>)}
              {h.crashes?.map((c) => <li key={c.app} className="list-row"><span><b>{c.app}</b><small>app crashed</small></span><span className="val warn">{c.count}×</span></li>)}
            </ul>
          )}
          {h.recentFixes?.length > 0 && (
            <>
              <h2 style={{ marginTop: 16 }}>Recent fixes</h2>
              <ul className="list">{h.recentFixes.map((f, i) => <li key={i} className="list-row"><span><b>{f.name}</b><small>{ago(f.time)}</small></span><span className="muted">{f.status}</span></li>)}</ul>
            </>
          )}
        </section>}
      </div>
      {actions.length > 0 && (
        <section className="card">
          <h2>Quick fixes</h2>
          <p className="muted">Run a fix on your device right now. It takes under a minute and you can keep working.</p>
          <div className="quick-fixes">{actions.map((a) => <QuickFix key={a.id} a={a} device={device} />)}</div>
        </section>
      )}
    </>
  );
}

const Check = ({ c, bad: isBad }) => (
  <li className="list-row"><span><b>{c.label}</b>{isBad && <small>{hint(c)}</small>}</span><span className={`val ${isBad ? 'warn' : 'good'}`}>{c.value}{c.unit && ` ${c.unit}`}</span></li>
);

function QuickFix({ a, device }) {
  const { state, run } = useNexthinkFix(a, device);
  const label = state === 'busy' ? 'Starting…' : state === 'running' ? 'Running…' : a.name;
  return <button className="btn ghost" onClick={run} disabled={state !== 'idle'}><Icon name={state === 'done' ? 'check' : 'bolt'} size={16} /> {label}</button>;
}
