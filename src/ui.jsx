import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';

const P = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  ticket: 'M4 6h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4zM10 6v12',
  plus: 'M12 5v14M5 12h14',
  laptop: 'M4 5h16v10H4zM2 19h20',
  apps: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  wrench: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z',
  pulse: 'M3 12h4l3-8 4 16 3-8h4',
  headset: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v5H5a1 1 0 0 1-1-1zM20 14h-3v5h2a1 1 0 0 0 1-1z',
  pin: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  chat: 'M4 5h16v11H8l-4 4z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  sync: 'M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4',
  check: 'M5 12.5 10 17 19 7',
  alert: 'M12 3 2 20h20zM12 10v4M12 17v.5',
  x: 'M6 6l12 12M18 6 6 18',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  send: 'M4 12 20 4l-6 16-3-7z',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  eye: 'M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  cup: 'M5 8h11v6a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5zM16 10h2a2 2 0 0 1 0 4h-2M8 3v2M12 3v2',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  bag: 'M5 8h14l-1.2 12H6.2zM9 8V6.5a3 3 0 0 1 6 0V8',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  gauge: 'M4 18a9 9 0 1 1 16 0M12 13l4-4M12 13.5a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1z',
  palette: 'M12 3a9 9 0 1 0 0 18c1.2 0 1.6-.9 1.2-1.8-.4-.9.2-2 1.3-2H17a4 4 0 0 0 4-4C21 7.2 17 3 12 3zM7.5 12h.01M9.5 7.5h.01M14.5 7.5h.01M17 11.5h.01',
  copy: 'M8 8h11v12H8zM5 16V4h11',
  book: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19a2 2 0 0 1 2-2h13v4H6a2 2 0 0 1-2-2zM9 7h6',
  broadcast: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7M5.6 18.4a9 9 0 0 1 0-12.8M18.4 5.6a9 9 0 0 1 0 12.8',
  cloud: 'M7 18a5 5 0 0 1-.6-10A6 6 0 0 1 18 8.5 4.5 4.5 0 0 1 17.5 18z',
  folder: 'M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  file: 'M6 3h8l5 5v13H6zM14 3v5h5',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  thumbsUp: 'M7 11v9H4v-9zM7 11l4-8a2 2 0 0 1 2 2v4h6a2 2 0 0 1 2 2.3l-1.2 7A2 2 0 0 1 17.8 20H7',
  thumbsDown: 'M7 13V4H4v9zM7 13l4 8a2 2 0 0 0 2-2v-4h6a2 2 0 0 0 2-2.3l-1.2-7A2 2 0 0 0 17.8 4H7',
  stretch: 'M12 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5 9l7 1 7-1M12 10v5l-3 6M12 15l3 6',
};
export const Icon = ({ name, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={P[name]} />
  </svg>
);

// ---- Auto-refresh -------------------------------------------------------------------------
// Every 5 minutes (while the window is visible, and when you come back to it after 5+ minutes)
// every open page re-reads its data in the background: no spinner, what's on screen stays until
// the new data arrives, and a failed refresh keeps the old data.
// Aura also checks whether a newer build has been published and then reloads itself (like
// Ctrl+Shift+R), but only while nobody is typing and no dialog is open, so nothing is lost.
const REFRESH_MS = 5 * 60_000;
const refreshers = new Set();
let lastRefresh = Date.now();
function refreshAll() {
  lastRefresh = Date.now();
  refreshers.forEach((f) => { try { f(); } catch { /* ignore */ } });
  checkForNewVersion();
}
const busy = () => {
  const el = document.activeElement;
  const typing = el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
  return typing || !!document.querySelector('.overlay');
};
const scriptOf = (html) => (html.match(/<script[^>]+src="([^"]*\/assets\/[^"]+\.js)"/) || [])[1] || null;
let pendingReload = false;
async function checkForNewVersion() {
  const mine = document.querySelector('script[src*="/assets/"]')?.getAttribute('src');
  if (!mine) return; // development server: Vite updates the page itself
  try {
    const html = await (await fetch(`/index.html?v=${Date.now()}`, { cache: 'no-store' })).text();
    const latest = scriptOf(html);
    if (latest && latest !== mine) pendingReload = true;
  } catch { return; }
  if (pendingReload && !busy()) window.location.reload();
}
if (typeof window !== 'undefined') {
  setInterval(() => { if (document.visibilityState === 'visible') refreshAll(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastRefresh >= REFRESH_MS) refreshAll();
  });
  // A new version found while busy: reload as soon as the user is done (focus leaves a field / dialog closes).
  setInterval(() => { if (pendingReload && document.visibilityState === 'visible' && !busy()) window.location.reload(); }, 20_000);
}

export function useApi(path, deps = []) {
  const [state, set] = useState({ loading: !!path, data: null, error: null, notConnected: null });
  const load = useCallback(() => {
    if (!path) return;
    set((s) => ({ ...s, loading: true, error: null, notConnected: null }));
    api(path).then((data) => set({ loading: false, data, error: null, notConnected: null }), (e) => set({ loading: false, data: null, error: e.message, notConnected: e.notConnected || null }));
  }, [path]); // eslint-disable-line
  // Background refresh: keep showing the current data; only replace it on success.
  const quiet = useCallback(() => {
    if (!path) return;
    api(path).then((data) => set({ loading: false, data, error: null, notConnected: null }), () => {});
  }, [path]); // eslint-disable-line
  useEffect(load, [load, ...deps]); // eslint-disable-line
  useEffect(() => { refreshers.add(quiet); return () => { refreshers.delete(quiet); }; }, [quiet]);
  return { ...state, reload: load };
}

export const Spinner = ({ label = 'Loading…' }) => (
  <div className="spinner" role="status"><span className="spin" />{label}</div>
);
export const ErrorBox = ({ error, onRetry }) => (
  <div className="error-box"><Icon name="alert" /><span>{error}</span>{onRetry && <button className="btn ghost sm" onClick={onRetry}>Try again</button>}</div>
);
export const Loadable = ({ q, children, label }) =>
  q.notConnected ? <NotConnected system={q.notConnected} /> : !q.data && !q.error ? <Spinner label={label} /> : q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : children(q.data);

// Shown instead of data when the system behind a feature isn't connected yet.
export const NotConnected = ({ system, compact }) =>
  compact ? <p className="muted">Not available yet: {system} is not connected.</p> : (
    <div className="card not-connected">
      <span className="nc-icon"><Icon name="bolt" size={22} /></span>
      <div><h3>Coming soon</h3><p className="muted">This feature will appear once {system} is connected to Aura.</p></div>
    </div>
  );

export const Badge = ({ tone = 'neutral', children }) => <span className={`badge ${tone}`}>{children}</span>;

export const ago = (iso) => {
  if (!iso) return 'never';
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};

export const stateTone = (s = '') => {
  s = s.toLowerCase();
  if (/(resolved|closed|complete)/.test(s)) return 'good';
  if (/(hold|awaiting|pending)/.test(s)) return 'warn';
  if (/(cancel)/.test(s)) return 'neutral';
  return 'info';
};

const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((text, tone = 'good') => {
    const id = Math.random();
    setItems((x) => [...x, { id, text, tone }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}><Icon name={t.tone === 'bad' ? 'alert' : 'check'} />{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function PageHead({ title, sub, source, children }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      <div className="page-actions">
        {source && <span className="source">via {source}</span>}
        {children}
      </div>
    </header>
  );
}

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  // Rendered into <body> so a parent with a transform or backdrop-filter (e.g. the top bar)
  // can't trap or clip the dialog.
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        <div className="modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
