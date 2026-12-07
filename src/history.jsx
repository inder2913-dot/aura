import { useEffect, useState } from 'react';
import { Badge, Icon, ago, useApi } from './ui.jsx';

// History shown inside each feature's own tab (tickets, tech bar, fixes, devices).
// Entries come from GET /api/history: what the user did in Aura, with the outcome the
// other system reported (filled in by the Aura API in the background).

export const OPEN = new Set(['requested', 'in_progress']);
export const TONE = { succeeded: 'good', failed: 'bad', expired: 'warn', cancelled: 'neutral', in_progress: 'info', requested: 'neutral' };
const LABEL = { succeeded: 'Done', failed: 'Failed', expired: 'Expired', cancelled: 'Cancelled', in_progress: 'In progress', requested: 'Sending' };
const ICON = { ticket: 'ticket', ticket_comment: 'chat', walkup_checkin: 'pin', walkup_cancel: 'pin', intune_fix: 'wrench', nexthink_fix: 'wrench', device_sync: 'sync', remote_session: 'headset', catalog_request: 'bag', approval: 'check', app_install: 'apps', app_uninstall: 'x' };

// params: { types: 'a,b', device, ref }. Re-checks every 30 s while something is still running.
export function useHistory(params, deps = []) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
  const q = useApi(`/history?${qs}`, deps);
  const open = (q.data?.items || []).some((e) => OPEN.has(e.status));
  useEffect(() => {
    if (!open) return undefined;
    const t = setInterval(q.reload, 30_000);
    return () => clearInterval(t);
  }, [open, q.reload]);
  return q;
}

export const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(+d) ? '' : d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

// A card with the history list. Hidden when the history isn't available (e.g. demo mode).
export function History({ q, title = 'History', empty = 'Nothing yet.', limit = 8, hideDevice }) {
  const [all, setAll] = useState(false);
  if (q.notConnected || (q.error && !q.data)) return null;
  const items = q.data?.items || [];
  const shown = all ? items : items.slice(0, limit);
  return (
    <section className="card history">
      <div className="card-head">
        <h2>{title}</h2>
        <button className="btn ghost sm" onClick={q.reload} disabled={q.loading}><Icon name="sync" size={14} /> Refresh</button>
      </div>
      {!q.data ? <p className="muted">Loading…</p> : items.length === 0 ? <p className="muted">{empty}</p> : (
        <>
          <ul className="act-list">{shown.map((e) => <HistoryRow key={e.id} e={e} hideDevice={hideDevice} />)}</ul>
          {items.length > limit && <button className="btn ghost sm" onClick={() => setAll((v) => !v)}>{all ? 'Show less' : `Show all ${items.length}`}</button>}
        </>
      )}
    </section>
  );
}

export function HistoryRow({ e, hideDevice }) {
  const sub = [
    <span key="t" title={new Date(e.createdAt).toLocaleString()}>{when(e.createdAt)} ({ago(e.createdAt)})</span>,
    !hideDevice && e.device?.name && <span key="d">{e.device.name}</span>,
    e.ref?.number && <span key="n" className="mono">{e.ref.number}</span>,
    e.source === 'servicenow' && <span key="s">from ServiceNow</span>,
  ].filter(Boolean);
  return (
    <li className={`act-row ${e.status}`}>
      <span className={`act-icon ${TONE[e.status] || 'neutral'}`}><Icon name={ICON[e.type] || 'bolt'} size={18} /></span>
      <div className="act-main">
        <div className="act-top">
          <b>{e.title}</b>
          <Badge tone={TONE[e.status] || 'neutral'}>{e.statusText || LABEL[e.status] || e.status}</Badge>
        </div>
        <div className="act-sub">{sub.map((s, i) => [i > 0 && <span key={`sep${i}`} aria-hidden> · </span>, s])}</div>
        {e.result && <p className="act-result">{e.result}</p>}
      </div>
    </li>
  );
}
