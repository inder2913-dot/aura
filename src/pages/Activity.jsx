import { useEffect, useMemo, useState } from 'react';
import { Badge, Icon, Loadable, PageHead, ago, useApi } from '../ui.jsx';

// #/activity - everything the user did in Aura and how it turned out, plus tickets and
// tech bar visits found in ServiceNow. Outcomes are filled in by the Aura API as the
// other systems report them.

const GROUPS = [
  ['all', 'All', () => true],
  ['tickets', 'Tickets', (e) => e.type === 'ticket' || e.type === 'ticket_comment'],
  ['walkup', 'Tech bar', (e) => e.type.startsWith('walkup')],
  ['fixes', 'Self-heal', (e) => e.type === 'intune_fix' || e.type === 'nexthink_fix'],
  ['devices', 'Devices', (e) => e.type === 'device_sync'],
];
const STATUSES = [
  ['any', 'Any status', () => true],
  ['open', 'In progress', (e) => e.status === 'requested' || e.status === 'in_progress'],
  ['done', 'Succeeded', (e) => e.status === 'succeeded'],
  ['problem', 'Failed or expired', (e) => e.status === 'failed' || e.status === 'expired'],
  ['cancelled', 'Cancelled', (e) => e.status === 'cancelled'],
];
const OPEN = new Set(['requested', 'in_progress']);

export default function Activity() {
  const q = useApi('/activity');
  const [group, setGroup] = useState('all');
  const [status, setStatus] = useState('any');
  const [search, setSearch] = useState('');

  // While something is still running, check again every 30 seconds.
  const anyOpen = (q.data?.items || []).some((e) => OPEN.has(e.status));
  useEffect(() => {
    if (!anyOpen) return undefined;
    const t = setInterval(q.reload, 30_000);
    return () => clearInterval(t);
  }, [anyOpen]); // eslint-disable-line

  const items = useMemo(() => {
    const g = GROUPS.find(([k]) => k === group)[2];
    const s = STATUSES.find(([k]) => k === status)[2];
    const text = search.trim().toLowerCase();
    return (q.data?.items || []).filter((e) => g(e) && s(e) && (!text || `${e.title} ${e.ref?.number || ''} ${e.device?.name || ''} ${e.result || ''}`.toLowerCase().includes(text)));
  }, [q.data, group, status, search]);

  return (
    <>
      <PageHead title="My activity" sub="What you've done in Aura and how it turned out." source="Aura">
        <button className="btn ghost" onClick={q.reload} disabled={q.loading}><Icon name="sync" size={16} /> Refresh</button>
      </PageHead>
      <div className="toolbar">
        <div className="seg" role="tablist">
          {GROUPS.map(([k, label]) => <button key={k} role="tab" aria-selected={group === k} className={group === k ? 'on' : ''} onClick={() => setGroup(k)}>{label}</button>)}
        </div>
        <select className="act-select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          {STATUSES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <label className="search"><Icon name="search" size={16} /><input placeholder="Search activity" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
      </div>
      <Loadable q={q} label="Loading your activity…">
        {(d) => (
          <>
            {d.partial?.length > 0 && <p className="note"><Icon name="alert" size={16} /> Couldn't load your {d.partial.join(' and ')} from ServiceNow just now. Showing what Aura recorded.</p>}
            {items.length === 0 ? (
              <div className="card empty">{d.items.length === 0 ? 'Nothing here yet. Things you do in Aura (tickets, tech bar visits, fixes) will show up here.' : 'Nothing matches these filters.'}</div>
            ) : (
              byDay(items).map(([day, list]) => (
                <section key={day} className="card act-day">
                  <h3 className="act-day-title">{day}</h3>
                  <ul className="act-list">{list.map((e) => <ActivityRow key={e.id} e={e} />)}</ul>
                </section>
              ))
            )}
          </>
        )}
      </Loadable>
    </>
  );
}

const ICON = { ticket: 'ticket', ticket_comment: 'chat', walkup_checkin: 'pin', walkup_cancel: 'pin', intune_fix: 'wrench', nexthink_fix: 'wrench', device_sync: 'sync' };
const TONE = { succeeded: 'good', failed: 'bad', expired: 'warn', cancelled: 'neutral', in_progress: 'info', requested: 'neutral' };
const LABEL = { succeeded: 'Done', failed: 'Failed', expired: 'Expired', cancelled: 'Cancelled', in_progress: 'In progress', requested: 'Sending' };

const fmtTime = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
const fmtFull = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? '' : d.toLocaleString(); };

function byDay(items) {
  const out = new Map();
  const today = new Date().toDateString();
  const yday = new Date(Date.now() - 86_400_000).toDateString();
  for (const e of items) {
    const d = new Date(e.createdAt);
    const k = Number.isNaN(+d) ? 'Earlier' : d.toDateString() === today ? 'Today' : d.toDateString() === yday ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(e);
  }
  return [...out.entries()];
}

function links(e) {
  const out = [];
  if ((e.type === 'ticket' || e.type === 'ticket_comment') && e.ref?.id && e.ref?.kind) out.push([`#/tickets/${e.ref.kind}/${e.ref.id}`, 'View ticket']);
  if (e.type === 'walkup_checkin' && OPEN.has(e.status)) out.push(['#/walkup', 'Open tech bar']);
  if (e.type === 'intune_fix' || e.type === 'nexthink_fix') {
    const src = e.type === 'intune_fix' ? 'intune' : 'nexthink';
    if (e.status === 'failed' || e.status === 'expired') { out.push([`#/fixes/${src}`, 'Try again']); out.push(['#/tickets/new', 'Raise a ticket']); }
    else out.push([`#/fixes/${src}`, 'Open fixes']);
  }
  if (e.type === 'device_sync' && (e.status === 'expired' || e.status === 'failed')) out.push(['#/devices', 'My devices']);
  return out;
}

export function ActivityRow({ e, compact }) {
  const sub = [
    <span key="t" title={fmtFull(e.createdAt)}>{compact ? ago(e.createdAt) : fmtTime(e.createdAt)}</span>,
    e.device?.name && <span key="d">{e.device.name}</span>,
    e.ref?.number && <span key="n" className="mono">{e.ref.number}</span>,
    e.meta?.via && <span key="v">via {e.meta.via}</span>,
    e.source === 'servicenow' && <span key="s">found in ServiceNow</span>,
  ].filter(Boolean);
  const l = compact ? [] : links(e);
  return (
    <li className={`act-row ${e.status}`}>
      <span className={`act-icon ${TONE[e.status] || 'neutral'}`}><Icon name={ICON[e.type] || 'bolt'} size={18} /></span>
      <div className="act-main">
        <div className="act-top">
          <b>{e.title}</b>
          <Badge tone={TONE[e.status] || 'neutral'}>{e.statusText || LABEL[e.status] || e.status}</Badge>
        </div>
        <div className="act-sub">{sub.map((s, i) => [i > 0 && <span key={`sep${i}`} aria-hidden> · </span>, s])}</div>
        {!compact && e.result && <p className="act-result">{e.result}</p>}
        {l.length > 0 && <div className="act-links">{l.map(([href, label]) => <a key={href + label} href={href}>{label} <Icon name="arrow" size={13} /></a>)}</div>}
      </div>
    </li>
  );
}
