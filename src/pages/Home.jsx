import { useApp } from '../App.jsx';
import { Icon, useApi, Badge, ago, stateTone, NotConnected } from '../ui.jsx';

const ACTIONS = [
  ['tickets/new', 'Report an issue', 'Something broken? Tell us and we will fix it.', 'ticket', 'violet'],
  ['remote', 'Get remote help', 'An engineer joins your screen right now.', 'headset', 'teal'],
  ['apps', 'Install software', 'Approved apps, installed for you.', 'apps', 'blue'],
  ['health', 'Check my device', 'See what is healthy and what needs attention.', 'pulse', 'green'],
  ['walkup', 'Visit the tech bar', 'Join the queue before you walk over.', 'pin', 'amber'],
  ['chat', 'Chat with us', 'Ask the virtual agent or a live agent.', 'chat', 'pink'],
  ['knowledge', 'Find an answer', 'Search how-to guides and FAQs.', 'book', 'violet'],
  ['files', 'My files', 'Your OneDrive files, right here.', 'cloud', 'blue'],
  ['wellbeing', 'Take a break', 'See your screen time and recharge.', 'cup', 'green'],
];

export default function Home() {
  const { me, go, cfg } = useApp();
  const tickets = useApi('/tickets');
  const devices = useApi('/devices');
  const pc = devices.data?.find((d) => d.current) || devices.data?.find((d) => /windows/i.test(d.os)) || devices.data?.[0];
  // Device health from Nexthink when connected, otherwise from Intune.
  const healthSrc = cfg.integrations.nexthink !== 'off' ? 'nexthink' : cfg.integrations.intune !== 'off' ? 'intune' : null;
  const health = useApi(!pc || !healthSrc ? null : healthSrc === 'nexthink' ? `/health/${encodeURIComponent(pc.name)}` : `/devices/${encodeURIComponent(pc.id)}/health`);
  const open = (tickets.data || []).filter((t) => !/(resolved|closed|cancel|complete)/i.test(t.state));
  const issues = (health.data?.checks || []).filter(bad);
  const hour = new Date().getHours();

  return (
    <>
      <section className="hero">
        <div>
          <p className="eyebrow">{hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}</p>
          <h1>Hi {me?.firstName || me?.name?.split(' ')[0] || 'there'}, how can we help today?</h1>
          <p className="hero-sub">Everything IT in one place: tickets, software, device health and live help.</p>
        </div>
        <div className="hero-stats">
          <Stat n={tickets.data ? open.length : '—'} label="Open tickets" onClick={() => go('tickets')} />
          <Stat n={health.data?.dexScore ?? '—'} label="Device score /10" onClick={() => go(`health/${healthSrc || 'intune'}`)} />
          <Stat n={pc ? (pc.compliance === 'compliant' ? 'Yes' : 'No') : '—'} label="Compliant" onClick={() => go('devices')} />
        </div>
      </section>

      <section className="actions">
        {ACTIONS.map(([to, title, sub, icon, tone]) => (
          <button key={to} className="action" onClick={() => go(to)}>
            <span className={`action-icon ${tone}`}><Icon name={icon} size={22} /></span>
            <span><b>{title}</b><small>{sub}</small></span>
          </button>
        ))}
      </section>

      <div className="grid-2">
        <section className="card">
          <div className="card-head"><h2>Your open tickets</h2><a href="#/tickets">View all <Icon name="arrow" size={14} /></a></div>
          {tickets.notConnected ? <NotConnected system={tickets.notConnected} compact /> : tickets.error ? <p className="muted">{tickets.error}</p> : tickets.loading || !tickets.data ? <p className="muted">Loading…</p> : open.length === 0 ? <p className="muted">Nothing open. Nice!</p> : (
            <ul className="list">
              {open.slice(0, 4).map((t) => (
                <li key={t.id}><a href={`#/tickets/${t.type}/${t.id}`} className="list-row">
                  <span><b>{t.title}</b><small>{t.number} · updated {ago(t.updated)}</small></span>
                  <Badge tone={stateTone(t.state)}>{t.state}</Badge>
                </a></li>
              ))}
            </ul>
          )}
        </section>
        <section className="card">
          <div className="card-head"><h2>{pc ? pc.name : 'Your device'}</h2><a href={`#/health/${healthSrc || 'intune'}`}>Details <Icon name="arrow" size={14} /></a></div>
          {devices.notConnected || health.notConnected ? <NotConnected system={devices.notConnected || health.notConnected} compact /> : health.error || devices.error ? <p className="muted">{health.error || devices.error}</p> : !pc && devices.data ? <p className="muted">No managed device found.</p> : !health.data ? <p className="muted">Checking your device…</p> : !health.data.found ? <p className="muted">No health data yet.</p> : issues.length === 0 ? (
            <p className="ok-line"><Icon name="check" /> Everything looks healthy.</p>
          ) : (
            <ul className="list">
              {issues.map((c) => (
                <li key={c.key} className="list-row"><span><b>{c.label}</b><small>{c.value}{c.unit} — {hint(c)}</small></span><Badge tone="warn">Needs attention</Badge></li>
              ))}
              <li><button className="btn ghost sm" onClick={() => go(`fixes/${healthSrc || 'intune'}`)}><Icon name="wrench" size={16} /> See available fixes</button></li>
            </ul>
          )}
        </section>
      </div>
    </>
  );
}

export const bad = (c) => c.ok === false || (c.warn != null && c.value >= c.warn) || (c.warnBelow != null && c.value < c.warnBelow);
export const hint = (c) =>
  ({ compliance: 'open Company Portal to see what to fix', encryption: 'BitLocker should be on', sync: 'open Company Portal and sync', restart: 'restart your device', policy: 'open Company Portal to see what to fix', login: 'slow sign-in', restarts: 'frequent restarts', memory: 'close unused apps or restart', crashes: 'an app is crashing often', uptime: 'restart to apply updates', disk: 'free up space', cpu: 'something is using a lot of CPU', boot: 'slow start-up', bsod: 'Windows crashed (blue screen)', antivirus: 'contact IT if this stays', firewall: 'your firewall should be on' })[c.key] || 'above normal';

const Stat = ({ n, label, onClick }) => (
  <button className="stat" onClick={onClick}><b>{n}</b><span>{label}</span></button>
);
