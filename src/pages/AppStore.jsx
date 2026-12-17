import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { Icon, Loadable, PageHead, useApi, useToast } from '../ui.jsx';
import { useDevicePicker } from './shared.jsx';
import { History, useHistory } from '../history.jsx';

const hue = (s) => [...s].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;

export default function AppStore() {
  const { device, picker, notice } = useDevicePicker();
  const q = useApi(device?.id ? `/apps?deviceId=${encodeURIComponent(device.id)}` : '/apps', [device?.id]);
  const hist = useHistory({ types: 'app_install,app_uninstall', device: device?.id }, [device?.id]);
  const [search, setSearch] = useState('');
  const apps = useMemo(() => (q.data || []).filter((a) => `${a.name} ${a.publisher}`.toLowerCase().includes(search.toLowerCase())), [q.data, search]);

  return (
    <>
      <PageHead title="App store" sub="Software you're approved to use. Install it with one click." source="Microsoft Intune">{picker}</PageHead>
      {notice}
      <div className="toolbar"><label className="search wide"><Icon name="search" size={16} /><input placeholder="Search apps" value={search} onChange={(e) => setSearch(e.target.value)} /></label></div>
      <Loadable q={q} label="Finding apps you're eligible for…">
        {(all) => apps.length === 0 ? <div className="card empty">{all.length === 0 ? "No apps are available to you yet. IT makes apps available in Intune; ask the service desk if you need one." : 'No apps match your search.'}</div> : (
          <div className="app-grid">{apps.map((a) => <AppCard key={a.id} a={a} device={device} onStarted={hist.reload} />)}</div>
        )}
      </Loadable>
      <History q={hist} title={`Installs on ${device?.name || 'your device'}`} empty="You haven't installed anything from Aura on this device yet." limit={6} hideDevice />
      <p className="footnote">Don't see what you need? <a href="#/tickets/new">Request software</a> and we'll review it.</p>
    </>
  );
}

// The button reflects what's on the selected device (status comes from the server when a
// device is selected): Installed / Update / Installing / Retry / Install.
const minsAgo = (t) => Math.max(0, Math.round((Date.now() - Date.parse(t)) / 60_000));
const ago = (m) => (m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`);

function AppAction({ a, state, onInstall, onUninstall, onSync }) {
  const v = (x) => (x ? `v${String(x).replace(/^v/i, '')}` : '');
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { if (!confirm) return undefined; const t = setTimeout(() => setConfirm(false), 5000); return () => clearTimeout(t); }, [confirm]);
  if (state === 'busy') return <button className="btn primary block" disabled>Starting…</button>;
  if (state === 'removing') return <button className="btn ghost block" disabled><Icon name="sync" size={16} /> Removal queued</button>;
  if (state === 'queued') return <button className="btn ghost block" disabled><Icon name="check" size={16} /> {a.status === 'update' ? 'Update queued' : 'Install queued'}</button>;
  // Uninstall: only offered for apps this user installed from Aura (server decides: a.canUninstall).
  // First click asks to confirm (for 5 s).
  const remove = a.canUninstall && (
    <button className={`btn ${confirm ? 'danger' : 'ghost'} app-remove`} onClick={() => (confirm ? (setConfirm(false), onUninstall()) : setConfirm(true))} title={`Remove ${a.name} from this device`}>
      {confirm ? 'Confirm' : 'Uninstall'}
    </button>
  );
  switch (a.status) {
    case 'installed':
      return (
        <div className="app-state">
          {a.note ? <small className="muted">{a.note}</small>
            : a.installedVersion ? <small className="muted">{v(a.installedVersion)}{a.latestVersion && a.latestVersion === a.installedVersion ? ' · up to date' : ''}</small>
              : <small className="muted">Version shows once your device reports its app list (usually within a day).</small>}
          <div className="app-row">
            <button className="btn ghost block app-installed" disabled><Icon name="check" size={16} /> Installed</button>
            {remove}
          </div>
        </div>
      );
    case 'update':
      return (
        <div className="app-state">
          <small className="muted">You have {v(a.installedVersion)}</small>
          <div className="app-row">
            <button className="btn primary block" onClick={onInstall}><Icon name="sync" size={16} /> Update to {v(a.latestVersion)}</button>
            {remove}
          </div>
        </div>
      );
    case 'installing':
      return <button className="btn ghost block" disabled><Icon name="sync" size={16} /> Installing…</button>;
    case 'uninstalling': {
      // Windows applies a removal at its next app check (the Intune Management Extension runs
      // about hourly; a sync can bring it forward), so say how long it's been and offer a sync.
      const m = a.removeRequestedAt ? minsAgo(a.removeRequestedAt) : null;
      return (
        <div className="app-state">
          <small className="muted">
            {m === null ? 'Waiting for your device to remove it.'
              : m < 60 ? `Requested ${ago(m)}. Windows removes it at its next app check, which can take up to an hour.`
              : `Requested ${ago(m)} and not removed yet. Make sure the device is on and connected, then sync it.`}
          </small>
          <div className="app-row">
            <button className="btn ghost block" disabled><Icon name="sync" size={16} /> Removing…</button>
            {m !== null && m >= 10 && <button className="btn ghost app-remove" onClick={onSync} title="Ask the device to check in with Intune now">Sync device</button>}
          </div>
        </div>
      );
    }
    case 'failed':
      return (
        <div className="app-state">
          <small className="app-error">Last install failed{a.error ? `: ${a.error}` : ''}</small>
          <button className="btn primary block" onClick={onInstall}>Retry install</button>
        </div>
      );
    default:
      return <button className="btn primary block" onClick={onInstall}>Install</button>;
  }
}

// Long store descriptions are clamped to a few lines; "More" shows the rest, "Less" folds it back.
function AppDesc({ text }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const check = () => setLong(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  return (
    <div className="app-desc-wrap">
      <p ref={ref} className={`app-desc${open ? '' : ' clamped'}`}>{text}</p>
      {(long || open) && (
        <button type="button" className="app-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? 'Less' : 'More'}
        </button>
      )}
    </div>
  );
}

function AppCard({ a, device, onStarted }) {
  const toast = useToast();
  const [state, setState] = useState('idle');
  const install = async () => {
    setState('busy');
    try {
      const r = await api(`/apps/${a.id}/install`, { method: 'POST', body: { deviceId: device?.id, deviceName: device?.name, name: a.name } });
      onStarted?.();
      if (r.mode === 'companyPortal') {
        // Not set up for one-click install: hand off to Company Portal. If it isn't installed,
        // Windows has nothing to open and the page keeps focus - say so instead of doing nothing.
        let left = false;
        const blur = () => { left = true; };
        window.addEventListener('blur', blur, { once: true });
        window.location.href = r.launchUrl;
        toast('Opening Company Portal to finish the install…');
        setTimeout(() => {
          window.removeEventListener('blur', blur);
          if (!left) toast("Company Portal didn't open. It may not be installed on this device: get it from the Microsoft Store, or ask IT.", 'bad');
        }, 3000);
        setState('idle');
      } else { toast(r.message); setState('queued'); }
    } catch (e) { toast(e.message, 'bad'); setState('idle'); }
  };
  const uninstall = async () => {
    setState('busy');
    try {
      const r = await api(`/apps/${a.id}/uninstall`, { method: 'POST', body: { deviceId: device?.id, deviceName: device?.name, name: a.name } });
      onStarted?.();
      toast(r.message);
      setState('removing');
    } catch (e) { toast(e.message, 'bad'); setState('idle'); }
  };
  const sync = async () => {
    try {
      const r = await api(`/devices/${device.id}/sync`, { method: 'POST', body: { deviceName: device?.name } });
      toast(r.message || 'Sync requested.');
    } catch (e) { toast(e.message, 'bad'); }
  };
  return (
    <section className="card app">
      <div className="app-top">
        <span className="app-logo" style={{ background: `hsl(${hue(a.name)} 70% 94%)`, color: `hsl(${hue(a.name)} 55% 35%)` }}>{a.name[0]}</span>
        <div><h3>{a.name}</h3><small className="muted">{a.publisher}</small></div>
      </div>
      <AppDesc text={a.description || 'No description provided.'} />
      <AppAction a={a} state={state} onInstall={install} onUninstall={uninstall} onSync={sync} />
    </section>
  );
}
