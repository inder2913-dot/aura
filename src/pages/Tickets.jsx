import { useMemo, useState } from 'react';
import { useApp } from '../App.jsx';
import { api } from '../api.js';
import { Badge, Icon, Loadable, Modal, PageHead, ago, stateTone, useApi, useToast } from '../ui.jsx';
import { useHistory, when } from '../history.jsx';

export default function Tickets({ arg }) {
  const { go } = useApp();
  const q = useApi('/tickets');
  const [filter, setFilter] = useState(() => (arg === 'approvals' ? 'approvals' : 'open'));
  const pending = useApi('/approvals');
  const waiting = pending.data?.length || 0;
  const [search, setSearch] = useState('');
  const [type, id] = arg === 'approvals' ? [] : (arg || '').split('/');

  const rows = useMemo(() => (q.data || []).filter((t) => {
    const closed = /(resolved|closed|cancel|complete)/i.test(t.state);
    if (filter === 'open' && closed) return false;
    if (filter === 'closed' && !closed) return false;
    return !search || `${t.number} ${t.title}`.toLowerCase().includes(search.toLowerCase());
  }), [q.data, filter, search]);

  return (
    <>
      <PageHead title="My tickets" sub="Incidents you reported and things you requested." source="ServiceNow" />
      <div className="toolbar">
        <div className="seg" role="tablist">
          {['open', 'closed', 'all'].map((f) => <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f[0].toUpperCase() + f.slice(1)}</button>)}
          <button role="tab" aria-selected={filter === 'approvals'} className={filter === 'approvals' ? 'on' : ''} onClick={() => setFilter('approvals')}>My approvals{waiting > 0 && <span className="count">{waiting}</span>}</button>
        </div>
        <label className="search"><Icon name="search" size={16} /><input placeholder="Search by number or title" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
      </div>
      {filter === 'approvals' ? <Approvals pending={pending} search={search} /> : (
      <Loadable q={q} label="Loading your tickets…">
        {() => rows.length === 0 ? <div className="empty card">No tickets here.</div> : (
          <div className="card table-card">
            <table className="table">
              <thead><tr><th>Number</th><th>Summary</th><th>Status</th><th className="hide-sm">Assigned to</th><th className="hide-sm">Updated</th></tr></thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id} onClick={() => go(`tickets/${t.type}/${t.id}`)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && go(`tickets/${t.type}/${t.id}`)}>
                    <td><span className="mono">{t.number}</span><small className="type">{t.type === 'request' ? 'Request' : 'Incident'}</small></td>
                    <td>{t.title}</td>
                    <td><Badge tone={stateTone(t.state)}>{t.state}</Badge></td>
                    <td className="hide-sm">{t.assignedTo || <span className="muted">{t.group || 'Unassigned'}</span>}</td>
                    <td className="hide-sm muted">{ago(t.updated)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Loadable>
      )}
      {type === 'new' && <NewTicket onClose={() => go('tickets')} onCreated={(t) => { q.reload(); go(`tickets/${t.type}/${t.id}`); }} />}
      {type && type !== 'new' && id && <TicketDetail type={type} id={id} onClose={() => { go('tickets'); q.reload(); }} />}
    </>
  );
}

// Requests, changes and other records waiting for the user's approval in ServiceNow.
function Approvals({ pending, search }) {
  const [view, setView] = useState('pending');
  const decided = useApi(view === 'decided' ? '/approvals?view=decided' : null, [view]);
  const q = view === 'pending' ? pending : decided;
  const match = (a) => !search || `${a.number} ${a.title} ${a.requestedFor || ''}`.toLowerCase().includes(search.toLowerCase());
  return (
    <>
      <div className="toolbar">
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={view === 'pending'} className={view === 'pending' ? 'on' : ''} onClick={() => setView('pending')}>Waiting for me</button>
          <button role="tab" aria-selected={view === 'decided'} className={view === 'decided' ? 'on' : ''} onClick={() => setView('decided')}>Decided</button>
        </div>
        <button className="btn ghost sm" onClick={q.reload} disabled={q.loading}><Icon name="sync" size={14} /> Refresh</button>
      </div>
      <Loadable q={q} label="Loading your approvals…">
        {(list) => {
          const rows = (list || []).filter(match);
          if (!rows.length) return <div className="empty card">{view === 'pending' ? 'Nothing is waiting for your approval.' : "You haven't approved or rejected anything recently."}</div>;
          return <div className="appr-list">{rows.map((a) => <ApprovalCard key={a.id} a={a} onDone={() => { pending.reload(); decided.reload?.(); }} />)}</div>;
        }}
      </Loadable>
    </>
  );
}

function ApprovalCard({ a, onDone }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const [rejecting, setRejecting] = useState(false);
  const [why, setWhy] = useState('');
  const open = a.state === 'requested';
  const decide = async (action) => {
    if (action === 'reject' && !why.trim()) { setRejecting(true); return; }
    setBusy(action);
    try {
      await api(`/approvals/${a.id}`, { method: 'POST', body: { action, comment: action === 'reject' ? why : undefined, number: a.number } });
      toast(`${a.number} ${action === 'approve' ? 'approved' : 'rejected'}`);
      onDone();
    } catch (e) { toast(e.message, 'bad'); setBusy(null); }
  };
  return (
    <section className={`card appr ${open ? '' : 'done'}`}>
      <div>
        <div className="appr-head">
          <span className="mono">{a.number}</span>
          <Badge tone="neutral">{a.kind}</Badge>
          {!open && <Badge tone={a.state === 'approved' ? 'good' : 'bad'}>{a.stateLabel}</Badge>}
        </div>
        <h3 style={{ marginTop: 6 }}>{a.title}</h3>
        <div className="appr-meta">
          {a.requestedFor && <span>For <b>{a.requestedFor}</b></span>}
          {a.price && <span>Cost <b>{a.price}{a.quantity ? ` × ${a.quantity}` : ''}</b></span>}
          {a.risk && <span>Risk <b>{a.risk}</b></span>}
          {a.when && <span>Planned <b>{when(a.when.start)}</b></span>}
          <span>{open ? `Waiting ${ago(a.askedAt)}` : `Decided ${ago(a.decidedAt)}`}</span>
          {open && a.due && <span>Due <b>{a.due}</b></span>}
        </div>
        {a.description && <p className="appr-desc">{a.description}</p>}
        {!open && a.comments && <p className="appr-desc">{a.comments}</p>}
      </div>
      {open && (
        <div className="appr-actions">
          <button className="btn ghost bad" onClick={() => decide('reject')} disabled={!!busy}><Icon name="x" size={16} /> {busy === 'reject' ? 'Rejecting…' : 'Reject'}</button>
          <button className="btn primary" onClick={() => decide('approve')} disabled={!!busy}><Icon name="check" size={16} /> {busy === 'approve' ? 'Approving…' : 'Approve'}</button>
        </div>
      )}
      {open && rejecting && (
        <form className="appr-reject" onSubmit={(e) => { e.preventDefault(); decide('reject'); }}>
          <input autoFocus value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why are you rejecting it? The requester sees this." maxLength={2000} />
          <button className="btn ghost" type="button" onClick={() => { setRejecting(false); setWhy(''); }}>Cancel</button>
          <button className="btn primary" disabled={!why.trim() || !!busy}>Reject</button>
        </form>
      )}
    </section>
  );
}

const CATEGORIES = [['inquiry', 'Question / help'], ['software', 'Software'], ['hardware', 'Hardware'], ['network', 'Network / VPN'], ['database', 'Access & accounts']];

function NewTicket({ onClose, onCreated }) {
  const toast = useToast();
  const [f, setF] = useState({ title: '', description: '', urgency: '3', category: 'inquiry' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const t = await api('/tickets', { method: 'POST', body: f });
      toast(`Ticket ${t.number} created`);
      onCreated(t);
    } catch (e) { setErr(e.message); setBusy(false); }
  };
  return (
    <Modal title="Report an issue" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>What's wrong?<input required maxLength={160} autoFocus value={f.title} onChange={set('title')} placeholder="e.g. Teams crashes when I share my screen" /></label>
        <label>Tell us more<textarea rows={5} value={f.description} onChange={set('description')} placeholder="When did it start? Any error message? What have you tried?" /></label>
        <div className="row-2">
          <label>Category<select value={f.category} onChange={set('category')}>{CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>How urgent?<select value={f.urgency} onChange={set('urgency')}>
            <option value="3">I can keep working</option><option value="2">It slows me down a lot</option><option value="1">I can't work at all</option>
          </select></label>
        </div>
        {err && <p className="form-error">{err}</p>}
        <div className="form-actions"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit ticket'}</button></div>
      </form>
    </Modal>
  );
}

function TicketDetail({ type, id, onClose }) {
  const q = useApi(`/tickets/${type}/${id}`);
  const hist = useHistory({ types: 'ticket,ticket_comment', ref: id }, [q.data?.comments?.length]);
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try { await api(`/tickets/${type}/${id}/comments`, { method: 'POST', body: { text, number: q.data?.number } }); setText(''); q.reload(); toast('Comment added'); }
    catch (e) { toast(e.message, 'bad'); }
    setBusy(false);
  };
  return (
    <Modal title={q.data ? q.data.number : 'Ticket'} onClose={onClose} wide>
      <Loadable q={q}>
        {(t) => (
          <div className="ticket">
            <h3>{t.title}</h3>
            <div className="meta">
              <Badge tone={stateTone(t.state)}>{t.state}</Badge>
              <span>Priority: <b>{t.priority}</b></span>
              <span>Team: <b>{t.group || '—'}</b></span>
              <span>Engineer: <b>{t.assignedTo || 'Not yet assigned'}</b></span>
              <span>Opened {ago(t.opened)}</span>
            </div>
            {t.description && <p className="desc">{t.description}</p>}
            <h4>History</h4>
            <ul className="timeline">{timeline(t, hist.data?.items || []).map((ev, i) => (
              <li key={i} className={ev.tone || ''}><span className="tl-dot" /><span className="tl-when">{when(ev.at)}</span><span className="tl-text">{ev.text}</span></li>
            ))}</ul>
            <h4>Conversation</h4>
            <ul className="thread">
              {t.comments.length === 0 && <li className="muted">No updates yet.</li>}
              {t.comments.map((c, i) => <li key={i}><div className="bubble"><b>{c.by}</b><span className="muted"> · {ago(c.at)}</span><p>{c.text}</p></div></li>)}
            </ul>
            <form className="reply" onSubmit={send}>
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a comment for the support team" />
              <button className="btn primary" disabled={busy || !text.trim()}><Icon name="send" size={16} /> Send</button>
            </form>
          </div>
        )}
      </Loadable>
    </Modal>
  );
}

// Ticket timeline: opened / resolved / closed from ServiceNow, plus what the user did in Aura.
function timeline(t, aura) {
  const ev = [];
  const created = aura.find((e) => e.type === 'ticket');
  ev.push({ at: t.opened, text: created ? 'You reported this in Aura' : 'Ticket opened' });
  for (const e of aura) if (e.type === 'ticket_comment') ev.push({ at: e.createdAt, text: e.status === 'failed' ? `Your comment didn't go through: ${e.result || ''}` : 'You added a comment in Aura', tone: e.status === 'failed' ? 'bad' : '' });
  if (t.resolved) ev.push({ at: t.resolved, text: 'Resolved', tone: 'good' });
  if (t.closed) ev.push({ at: t.closed, text: /cancel/i.test(t.state) ? 'Cancelled' : 'Closed', tone: /cancel/i.test(t.state) ? '' : 'good' });
  if (!t.resolved && !t.closed) ev.push({ at: t.updated, text: `Now: ${t.state}${t.assignedTo ? ` · with ${t.assignedTo}` : t.group ? ` · with ${t.group}` : ''}`, tone: 'info' });
  return ev.filter((e) => e.at).sort((a, b) => new Date(a.at) - new Date(b.at));
}
