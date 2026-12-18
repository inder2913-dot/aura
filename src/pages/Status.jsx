import { useState } from 'react';
import { api } from '../api.js';
import { Badge, Icon, Loadable, Modal, PageHead, ago, useApi, useToast } from '../ui.jsx';

// #/status - major incidents from ServiceNow: what's down, since when, the latest updates,
// and "I'm affected" (a child incident linked to the major one).
const fmt = (iso) => (iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const since = (iso) => {
  if (!iso) return '';
  const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60_000));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
};

export default function Status() {
  const q = useApi('/major-incidents');
  const [report, setReport] = useState(null);
  return (
    <>
      <PageHead title="Service status" sub="Major incidents affecting IT services, with the latest updates from the IT team." source="ServiceNow">
        <button className="btn ghost sm" onClick={q.reload}><Icon name="sync" size={16} /> Refresh</button>
      </PageHead>
      <Loadable q={q} label="Checking service status…">
        {(d) => (
          <>
            {d.open.length === 0 ? (
              <section className="card mi-ok">
                <span className="mi-ok-icon"><Icon name="check" size={26} /></span>
                <div><h2>All services are running normally</h2><p className="muted">No major incidents right now. Checked {ago(d.checkedAt)}.</p></div>
              </section>
            ) : (
              <>
                <p className="mi-count"><span className="pulse-dot bad" /> {d.open.length} major incident{d.open.length === 1 ? '' : 's'} in progress</p>
                {d.open.map((i) => <Incident key={i.id} i={i} onReport={() => setReport(i)} />)}
              </>
            )}
            {d.recent.length > 0 && (
              <section className="card">
                <div className="card-head"><h2>Resolved in the last 24 hours</h2></div>
                <ul className="list">
                  {d.recent.map((i) => (
                    <li key={i.id} className="list-row">
                      <span><b>{i.title}</b><small>{[i.number, i.service, `resolved ${fmt(i.resolved)}`].filter(Boolean).join(' · ')}</small></span>
                      <Badge tone="good">Resolved</Badge>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {d.source === 'priority' && <p className="muted mi-foot">Showing critical (priority 1) incidents. Turn on Major Incident Management in ServiceNow to show only declared major incidents.</p>}
          </>
        )}
      </Loadable>
      {report && <Affected i={report} onClose={() => setReport(null)} onDone={() => { setReport(null); q.reload(); }} />}
    </>
  );
}

function Incident({ i, onReport }) {
  const [all, setAll] = useState(false);
  const shown = all ? i.updates : i.updates.slice(0, 1);
  return (
    <section className="card mi-card">
      <div className="mi-head">
        <span className="mi-icon"><Icon name="broadcast" size={22} /></span>
        <div className="mi-title">
          <h2>{i.title}</h2>
          <p className="muted">{[i.service && `Affects ${i.service}`, `started ${fmt(i.started)} (${since(i.started)} ago)`, i.number].filter(Boolean).join(' · ')}</p>
        </div>
        <Badge tone="bad">{i.state || 'In progress'}</Badge>
      </div>
      <div className="mi-updates">
        <h3>Latest update</h3>
        {shown.length === 0 ? <p className="muted">The IT team is working on it. Updates will appear here.</p> : (
          <ul className="timeline">
            {shown.map((u, n) => <li key={n} className="info"><span className="tl-dot" /><span className="tl-when">{fmt(u.at)}</span><span className="mi-text">{u.text}</span></li>)}
          </ul>
        )}
        {i.updates.length > 1 && <button className="app-more" onClick={() => setAll(!all)}>{all ? 'Show only the latest' : `Show all ${i.updates.length} updates`}</button>}
      </div>
      <div className="mi-foot-row">
        <span className="muted">{i.affected > 0 ? `${i.affected} ${i.affected === 1 ? 'person has' : 'people have'} reported being affected` : 'No one has reported being affected yet'}</span>
        {i.iAmAffected
          ? <span className="ok-line"><Icon name="check" size={16} /> You're marked as affected. We'll update you.</span>
          : <button className="btn primary sm" onClick={onReport}><Icon name="alert" size={16} /> I'm affected too</button>}
      </div>
    </section>
  );
}

function Affected({ i, onClose, onDone }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api(`/major-incidents/${i.id}/affected`, { method: 'POST', body: { note: note.trim() } });
      toast(r.already ? `You're already linked to this incident (${r.number}).` : `Thanks. We've logged ${r.number} and linked it to ${i.number}.`);
      onDone();
    } catch (err) { toast(err.message, 'bad'); setBusy(false); }
  };
  return (
    <Modal title="Tell us you're affected" onClose={onClose}>
      <form className="form" onSubmit={send}>
        <p className="muted">We'll log a ticket for you, linked to <b>{i.number}</b>: {i.title}. You'll get updates on it, and it closes when the major incident is resolved.</p>
        <label>How is it affecting you? (optional)
          <textarea rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. I can't open Outlook on my laptop" />
        </label>
        <div className="form-actions"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>{busy ? 'Sending…' : "I'm affected"}</button></div>
      </form>
    </Modal>
  );
}

// Shown at the top of every page while a major incident is open (dismissable per incident for this session).
export function MajorBanner({ enabled }) {
  const q = useApi(enabled ? '/major-incidents' : null);
  const [hidden, setHidden] = useState(() => { try { return JSON.parse(sessionStorage.getItem('aura.mi.hidden') || '[]'); } catch { return []; } });
  const open = (q.data?.open || []).filter((i) => !hidden.includes(i.id));
  if (!enabled || !open.length) return null;
  const hide = () => {
    const next = [...hidden, ...open.map((i) => i.id)];
    setHidden(next);
    try { sessionStorage.setItem('aura.mi.hidden', JSON.stringify(next)); } catch { /* ignore */ }
  };
  const i = open[0];
  return (
    <div className="mi-banner" role="alert">
      <Icon name="broadcast" />
      <p><b>{open.length > 1 ? `${open.length} major incidents: ` : 'Major incident: '}</b>{i.title}{i.service ? ` (${i.service})` : ''}{open.length > 1 ? ' and more' : ''}</p>
      <a className="btn sm" href="#/status">Details</a>
      <button className="icon-btn" onClick={hide} aria-label="Hide this message"><Icon name="x" size={16} /></button>
    </div>
  );
}
