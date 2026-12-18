import { createContext, useContext, useEffect, useState } from 'react';
import { initAuth, signOut, getToken } from './auth.js';
import { api } from './api.js';
import { Icon, Spinner, ToastProvider, ErrorBox } from './ui.jsx';
import Home from './pages/Home.jsx';
import Tickets from './pages/Tickets.jsx';
import Devices from './pages/Devices.jsx';
import AppStore from './pages/AppStore.jsx';
import Fixes from './pages/Fixes.jsx';
import Health from './pages/Health.jsx';
import RemoteSupport from './pages/RemoteSupport.jsx';
import Walkup from './pages/Walkup.jsx';
import Chat from './pages/Chat.jsx';
import Profile from './pages/Profile.jsx';
import Wellbeing, { BreakReminder } from './pages/Wellbeing.jsx';
import Request from './pages/Request.jsx';
import Knowledge from './pages/Knowledge.jsx';
import Status, { MajorBanner } from './pages/Status.jsx';
import Files from './pages/Files.jsx';
import SpeedTest from './SpeedTest.jsx';

// Take a break (#/wellbeing) is hidden for now: no menu item, no page, no background reminders.
// Set to true to bring it back.
const SHOW_TAKE_A_BREAK = false;

export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

// [id, label, icon, page, source shown under the label, sub-items]
// Sub-items: [arg, label, integration key used for the status dot].
const NAV = [
  ['home', 'Home', 'home', Home],
  ['status', 'Service status', 'broadcast', Status, 'ServiceNow'],
  ['tickets', 'My tickets', 'ticket', Tickets, 'ServiceNow'],
  ['knowledge', 'Knowledge', 'book', Knowledge, 'ServiceNow'],
  ['devices', 'My devices', 'laptop', Devices, 'Intune'],
  ['apps', 'App store', 'apps', AppStore, 'Intune'],
  ['files', 'My files', 'cloud', Files, 'OneDrive'],
  ['health', 'Device health', 'pulse', Health, null, [['intune', 'Intune', 'intune'], ['nexthink', 'Nexthink', 'nexthink']]],
  ['fixes', 'Self-heal fixes', 'wrench', Fixes, null, [['intune', 'Intune', 'intune'], ['nexthink', 'Nexthink', 'nexthink']]],
  ['remote', 'Remote support', 'headset', RemoteSupport, null, [['rescue', 'GoTo Rescue', 'rescue'], ['ema', 'Intel EMA', 'ema']]],
  ['walkup', 'Tech bar visit', 'pin', Walkup, 'ServiceNow'],
  ['chat', 'Chat with us', 'chat', Chat, 'ServiceNow'],
  ['wellbeing', 'Take a break', 'cup', Wellbeing, 'Employee health'],
];
// Pages reached from the top-bar buttons rather than the menu: #/request (Create new request), #/profile.
const VISIBLE_NAV = NAV.filter(([id]) => SHOW_TAKE_A_BREAK || id !== 'wellbeing');
const ROUTES = { ...Object.fromEntries(VISIBLE_NAV.map(([id, , , C]) => [id, C])), profile: Profile, request: Request };

const routeFromHash = () => {
  const [page, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  return { page: ROUTES[page] ? page : 'home', arg: rest.join('/') };
};

export default function App() {
  const [boot, setBoot] = useState({ state: 'loading' });
  const [route, setRoute] = useState(routeFromHash);
  const [me, setMe] = useState(null);
  const [navOpen, setNavOpen] = useState(false);
  const [open, setOpen] = useState(() => ({ [routeFromHash().page]: true })); // expanded menu groups

  useEffect(() => {
    (async () => {
      try {
        const cfg = await fetch('/api/config').then((r) => r.json());
        const account = await initAuth(cfg);
        if (!account) return;
        setBoot({ state: 'ready', cfg, account });
        api('/me').then(setMe, () => setMe(account.demo ? null : { name: account.name, firstName: account.name?.split(' ')[0] }));
      } catch (e) {
        setBoot({ state: 'error', error: e.message });
      }
    })();
    const h = () => { const r = routeFromHash(); setRoute(r); setOpen((o) => ({ ...o, [r.page]: true })); setNavOpen(false); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);

  if (boot.state === 'loading') return <div className="boot"><img src="/aura.svg" alt="" width="56" /><Spinner label="Signing you in…" /></div>;
  if (boot.state === 'error') return <div className="boot"><ErrorBox error={`Aura could not start: ${boot.error}`} /></div>;

  const Page = ROUTES[route.page];
  const go = (p) => (location.hash = `#/${p}`);
  const live = boot.cfg.integrations;
  const why = boot.cfg.integrationReasons || {};
  const LABEL = { live: 'live', error: 'error', unverified: 'not verified', off: 'not connected' };

  return (
    <AppCtx.Provider value={{ cfg: boot.cfg, me, go }}>
      <ToastProvider>
        {SHOW_TAKE_A_BREAK && <BreakReminder />}
        <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
          <aside className="sidebar">
            <a className="brand" href="#/home"><img src="/aura.svg" alt="" width="34" height="34" /><span><b>Hexaware</b> Aura</span></a>
            <nav>
              {VISIBLE_NAV.map(([id, label, icon, , source, subs]) =>
                !subs ? (
                  <a key={id} href={`#/${id}`} className={route.page === id ? 'active' : ''} aria-current={route.page === id ? 'page' : undefined}>
                    <Icon name={icon} /><span className="nav-label">{label}{source && <small>{source}</small>}</span>
                  </a>
                ) : (
                  <div key={id} className={`nav-group ${open[id] ? 'open' : ''}`}>
                    <button type="button" className={`nav-parent ${route.page === id ? 'active' : ''}`} aria-expanded={!!open[id]} onClick={() => setOpen((o) => ({ ...o, [id]: !o[id] }))}>
                      <Icon name={icon} /><span className="nav-label">{label}</span><span className="chev" aria-hidden>▸</span>
                    </button>
                    {open[id] && (
                      <div className="nav-sub">
                        {subs.map(([arg, sl, key]) => {
                          const on = route.page === id && (route.arg || subs[0][0]) === arg;
                          return (
                            <a key={arg} href={`#/${id}/${arg}`} className={on ? 'active' : ''} aria-current={on ? 'page' : undefined}>
                              <span className={`dot ${live[key] || 'off'}`} />{sl}
                            </a>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ),
              )}
            </nav>
            <Integrations live={live} why={why} label={LABEL} />
          </aside>
          <div className="main">
            <div className="topbar">
              <button className="icon-btn menu" onClick={() => setNavOpen((v) => !v)} aria-label="Menu"><Icon name="apps" /></button>
              <button className="btn primary sm" onClick={() => go('tickets/new')}><Icon name="plus" size={16} /> Report an issue</button>
              <button className="btn ghost sm" onClick={() => go('request')}><Icon name="bag" size={16} /> Create new request</button>
              <div className="spacer" />
              <SpeedTest />
              <ThemePicker />
              <a className="me" href="#/profile">
                <Avatar me={me} />
                <span className="me-text"><b>{me?.name || boot.account.name}</b><small>{me?.jobTitle || ''}</small></span>
              </a>
              {boot.cfg.authMode === 'entra' && <button className="icon-btn" onClick={signOut} title="Sign out" aria-label="Sign out"><Icon name="logout" /></button>}
            </div>
            <main className="content"><MajorBanner enabled={live.servicenow === 'live' && route.page !== 'status'} /><Page arg={route.arg} key={route.page} /></main>
          </div>
          <div className="scrim" onClick={() => setNavOpen(false)} />
        </div>
      </ToastProvider>
    </AppCtx.Provider>
  );
}

export function Avatar({ me, size = 36 }) {
  const { cfg } = useApp();
  const [src, setSrc] = useState(null);
  useEffect(() => {
    if (cfg.integrations.entra === 'off' || cfg.authMode !== 'entra') return;
    let url;
    getToken().then((t) =>
      fetch('/api/me/photo', { headers: { Authorization: `Bearer ${t}` } })).then((r) => r.ok && r.blob()).then((b) => b && setSrc((url = URL.createObjectURL(b)))).catch(() => {});
    return () => url && URL.revokeObjectURL(url);
  }, [cfg]);
  const initials = (me?.name || '?').split(' ').map((p) => p[0]).slice(0, 2).join('');
  return src ? <img className="avatar" src={src} width={size} height={size} alt="" /> : <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.38 }}>{initials}</span>;
}

// Theme picker (top-right). 5 themes; the choice is saved in this browser.
// index.html applies the saved theme before the app loads.
export const THEMES = [
  ['daylight', 'Daylight', 'Clean and light', ['#f5f6fb', '#4a32e0', '#00a7bb'], 'light'],
  ['lavender', 'Lavender', 'Soft light purple', ['#f7f4fc', '#6a2bd9', '#a855f7'], 'light'],
  ['midnight', 'Midnight', 'Dark indigo', ['#0f1120', '#8b7bff', '#33c9da'], 'dark'],
  ['ocean', 'Ocean', 'Dark teal', ['#0a1520', '#2dd4bf', '#38bdf8'], 'dark'],
  ['graphite', 'Graphite', 'Neutral dark with amber', ['#111113', '#f5a524', '#fb7c3c'], 'dark'],
  ['hexaware', 'Hexaware', 'The hexaware.com look', ['#f3f5fa', '#4527e0', '#2b8cff'], 'light'],
];
function applyTheme(id) {
  const t = THEMES.find((x) => x[0] === id) || THEMES[0];
  document.documentElement.setAttribute('data-theme', t[0]);
  document.documentElement.setAttribute('data-mode', t[4]);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t[3][0]);
  try { localStorage.setItem('aura.theme', t[0]); } catch { /* ignore */ }
}
function ThemePicker() {
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState(() => document.documentElement.getAttribute('data-theme') || 'daylight');
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!e.target.closest?.('.theme-pick')) setOpen(false); };
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const pick = (id) => { applyTheme(id); setCur(id); setOpen(false); };
  return (
    <div className="theme-pick">
      <button className="btn ghost sm" onClick={() => setOpen((v) => !v)} title="Change the colour theme" aria-haspopup="menu" aria-expanded={open}><Icon name="palette" size={16} /> Theme: {(THEMES.find((t) => t[0] === cur) || THEMES[0])[1]}</button>
      {open && (
        <div className="theme-menu" role="menu">
          <p>Theme</p>
          {THEMES.map(([id, name, sub, [bg, a, b]]) => (
            <button key={id} role="menuitemradio" aria-checked={cur === id} className={`theme-opt ${cur === id ? 'on' : ''}`} onClick={() => pick(id)}>
              <span className="swatch" aria-hidden><i style={{ background: bg }} /><i style={{ background: a }} /><i style={{ background: b }} /></span>
              <span>{name}<small>{sub}</small></span>
              {cur === id && <span className="tick"><Icon name="check" size={16} /></span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// "Connected systems" in the sidebar: one summary line, expandable to the full list.
const SYSTEMS = [['entra', 'Entra ID'], ['intune', 'Intune'], ['servicenow', 'ServiceNow'], ['nexthink', 'Nexthink'], ['rescue', 'GoTo Rescue'], ['ema', 'Intel EMA']];
function Integrations({ live, why, label }) {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem('aura.integrations.open') === '1'; } catch { return false; } });
  const toggle = () => setOpen((o) => { try { localStorage.setItem('aura.integrations.open', o ? '0' : '1'); } catch { /* ignore */ } return !o; });
  const setUp = SYSTEMS.filter(([k]) => live[k] && live[k] !== 'off');
  const ok = setUp.filter(([k]) => live[k] === 'live').length;
  const bad = setUp.filter(([k]) => live[k] === 'error').length;
  const tone = bad ? 'error' : ok === setUp.length ? 'live' : 'unverified';
  const summary = bad ? `${bad} system${bad > 1 ? 's' : ''} with a problem` : ok === setUp.length ? `All ${ok} systems live` : `${ok} of ${setUp.length} systems live`;
  return (
    <div className={`integrations ${open ? 'open' : ''}`}>
      <button type="button" className="int-toggle" aria-expanded={open} onClick={toggle} title="Which back-end systems are connected to Aura">
        <span className={`dot ${tone}`} />
        <span className="int-sum"><small>Connected systems</small>{summary}</span>
        <span className="chev" aria-hidden>▸</span>
      </button>
      {open && (
        <div className="int-list">
          {SYSTEMS.map(([k, l]) => (
            <div key={k} className="int-row" title={why[k] ? `${l}: ${why[k]}` : undefined}><span className={`dot ${live[k]}`} />{l}<em>{label[live[k]] || 'not connected'}</em></div>
          ))}
        </div>
      )}
    </div>
  );
}
