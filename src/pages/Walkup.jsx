import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Badge, Icon, Loadable, Modal, PageHead, useApi, useToast } from '../ui.jsx';
import { History, useHistory } from '../history.jsx';

// Tech bar visit (ServiceNow Walk-up). With SN_WALKUP_CHECKIN_PATH set, Aura shows the
// user's open visit, refuses a second check-in with a clear message, and can cancel a visit.
export default function Walkup() {
  const toast = useToast();
  const q = useApi('/walkup/locations');
  const cur = useApi('/walkup/current');
  const [ticket, setTicket] = useState(undefined); // undefined: use what /walkup/current returned
  const current = ticket !== undefined ? ticket : cur.data?.current || null;
  const [pick, setPick] = useState(null);
  const [askCancel, setAskCancel] = useState(false);
  const hist = useHistory({ types: 'walkup_checkin,walkup_cancel' }, [current?.number, current?.state, ticket]);

  const refresh = async (quiet) => {
    try { setTicket((await api('/walkup/current')).current || null); }
    catch (e) { if (!quiet) toast(e.message, 'bad'); }
  };

  // Keep the queue position fresh while the user is checked in.
  useEffect(() => {
    if (!current) return undefined;
    const t = setInterval(() => refresh(true), 30_000);
    return () => clearInterval(t);
  }, [current?.number]); // eslint-disable-line

  return (
    <>
      <PageHead title="Tech bar visit" sub="Check in online and walk over when it's nearly your turn." source="ServiceNow Walk-up" />
      {current && <TicketCard t={current} onRefresh={() => refresh(false)} onCancel={() => setAskCancel(true)} />}
      <Loadable q={q} label="Loading tech bar locations…">
        {(locs) => (
          <div className="device-grid">
            {locs.map((l) => {
              const mine = current && current.locationId === l.id;
              return (
                <section key={l.id} className={`card loc ${mine ? 'mine' : ''}`}>
                  <h3><Icon name="pin" size={18} /> {l.name}</h3>
                  {l.hours && <p className="muted">{l.hours}</p>}
                  {mine && <Badge tone="good">{current.beingServed ? 'Being served now' : current.queuePosition ? `You're #${current.queuePosition} in this queue` : "You're in this queue"}</Badge>}
                  {mine
                    ? <button className="btn ghost block" disabled><Icon name="check" size={16} /> Checked in</button>
                    : <button className="btn primary block" onClick={() => setPick(l)}>Check in here</button>}
                </section>
              );
            })}
          </div>
        )}
      </Loadable>
      <History q={hist} title="Your tech bar visits" empty="No tech bar visits yet." />
      {pick && (
        <Checkin
          loc={pick}
          current={current}
          onClose={() => setPick(null)}
          onTicket={setTicket}
          onDone={(t) => { setTicket(t); setPick(null); }}
        />
      )}
      {askCancel && current && (
        <CancelVisit t={current} onClose={() => setAskCancel(false)} onDone={(t) => { setTicket(t); setAskCancel(false); }} />
      )}
    </>
  );
}

function TicketCard({ t, onRefresh, onCancel }) {
  const serving = t.beingServed;
  const where = t.location || 'the tech bar';
  const line = serving
    ? `Please go to ${where} now.`
    : t.queuePosition
      ? `You're number ${t.queuePosition} in the queue. We'll notify you when it's your turn.`
      : "We'll notify you when it's your turn.";
  return (
    <section className={`card checked-in ${serving ? 'serving' : ''}`}>
      <Icon name={serving ? 'bolt' : 'check'} size={28} />
      <div className="ci-main">
        <h2>{serving ? 'A technician is ready for you' : `You're checked in at ${where}`}{t.number ? ` · ${t.number}` : ''}</h2>
        <p>{line}{t.reason ? ` Reason: ${t.reason}.` : ''}</p>
      </div>
      <div className="ci-actions">
        <button className="btn ghost" onClick={onRefresh}><Icon name="sync" size={16} /> Refresh</button>
        {!serving && <button className="btn ghost" onClick={onCancel}>Cancel my visit</button>}
      </div>
    </section>
  );
}

function Checkin({ loc, current, onClose, onTicket, onDone }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const elsewhere = current && current.locationId !== loc.id;

  const checkin = async () => {
    const r = await api('/walkup/checkin', { method: 'POST', body: { locationId: loc.id, locationName: loc.name, reason } });
    if (r.mode === 'portal') { window.open(r.launchUrl, '_blank', 'noopener'); toast('Opening the Walk-up portal to finish check-in'); onClose(); return; }
    toast(r.alreadyCheckedIn ? `You're already in the queue at ${loc.name}` : `Checked in at ${loc.name}`);
    onDone(r.current || { number: r.number, queuePosition: r.queuePosition, location: loc.name, locationId: loc.id });
  };

  const submit = async (e, { switchFrom } = {}) => {
    e?.preventDefault();
    if (!reason) { toast('Choose a reason for your visit', 'bad'); return; }
    setBusy(true);
    try {
      if (switchFrom) {
        const c = await api('/walkup/cancel', { method: 'POST' });
        onTicket(c.current || null);
      }
      await checkin();
    } catch (err) {
      // Known answers from ServiceNow come with a clear message and, if any, the user's open visit.
      if (err.current !== undefined) onTicket(err.current || null);
      toast(err.message, 'bad');
      setBusy(false);
    }
  };

  return (
    <Modal title={`Check in · ${loc.name}`} onClose={onClose}>
      <form className="form" onSubmit={(e) => (elsewhere ? e.preventDefault() : submit(e))}>
        {elsewhere && (
          <div className="notice">
            <Icon name="alert" />
            <p>You're already checked in at <b>{current.location}</b>{current.number ? ` (${current.number})` : ''}
              {current.beingServed ? ' and a technician is helping you, so you can\'t switch now.' : '. You can only be in one tech bar queue at a time.'}</p>
          </div>
        )}
        <label>Reason for your visit<select value={reason} onChange={(e) => setReason(e.target.value)} required>
          <option value="">Choose one</option><option>Laptop hardware issue</option><option>Collect new device / accessory</option><option>Password or MFA problem</option><option>Software help</option><option>Other</option>
        </select></label>
        <div className="form-actions">
          {elsewhere ? (
            <>
              <button type="button" className="btn ghost" onClick={onClose}>Keep my place</button>
              {!current.beingServed && (
                <button type="button" className="btn primary" disabled={busy} onClick={(e) => submit(e, { switchFrom: current })}>
                  {busy ? 'Switching…' : `Cancel it and check in here`}
                </button>
              )}
            </>
          ) : (
            <>
              <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Checking in…' : 'Check in'}</button>
            </>
          )}
        </div>
      </form>
    </Modal>
  );
}

function CancelVisit({ t, onClose, onDone }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api('/walkup/cancel', { method: 'POST' });
      toast(`Your visit${t.number ? ` ${t.number}` : ''} was cancelled`);
      onDone(r.current || null);
    } catch (e) {
      if (e.current !== undefined) onDone(e.current || null);
      toast(e.message, 'bad');
      setBusy(false);
    }
  };
  return (
    <Modal title="Cancel your visit?" onClose={onClose}>
      <p>You'll leave the queue at <b>{t.location || 'the tech bar'}</b>{t.number ? ` (${t.number})` : ''} and lose your place.</p>
      <div className="form-actions">
        <button type="button" className="btn ghost" onClick={onClose}>Keep my place</button>
        <button type="button" className="btn primary" disabled={busy} onClick={go}>{busy ? 'Cancelling…' : 'Cancel my visit'}</button>
      </div>
    </Modal>
  );
}
