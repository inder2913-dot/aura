import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Icon, NotConnected, PageHead, useApi, useToast } from '../ui.jsx';
import { useApp } from '../App.jsx';
import { History, useHistory } from '../history.jsx';

// #/remote/rescue | #/remote/ema
const TOOLS = {
  rescue: { name: 'GoTo Rescue', title: 'Remote support · GoTo Rescue', Page: Rescue },
  ema: { name: 'Intel EMA', title: 'Remote support · Intel EMA', Page: IntelEma },
};

export default function RemoteSupport({ arg }) {
  const { cfg } = useApp();
  const key = TOOLS[arg] ? arg : 'rescue';
  const { name, title, Page } = TOOLS[key];
  return (
    <>
      <PageHead title={title} sub="Let a support engineer see your screen and, if you allow it, take control to fix the problem." source={name} />
      {cfg.integrations[key] === 'off' ? <NotConnected system={name} /> : <Page />}
    </>
  );
}

// Two ways in: ask for help (joins the queue), or type the PIN an engineer gave you
// on a call (the engineer already has the session open and waits for you).
// #/remote/rescue?pin opens straight on the PIN tab.
function Rescue() {
  const toast = useToast();
  const history = useHistory({ types: 'remote_session' });
  const [mode, setMode] = useState(() => (/[?&]pin\b/.test(window.location.hash) ? 'pin' : 'ask'));
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState(null);
  const open = (s) => {
    setSession(s);
    if (s.joinUrl) window.open(s.joinUrl, '_blank', 'noopener');
    history.reload();
  };
  const start = async (e) => {
    e.preventDefault();
    setBusy(true);
    try { open(await api('/remote-support', { method: 'POST', body: { issue } })); } catch (e) { toast(e.message, 'bad'); }
    setBusy(false);
  };
  const join = async (pin) => {
    setBusy(true);
    try { open(await api('/remote-support/pin', { method: 'POST', body: { pin } })); } catch (e) { toast(e.message, 'bad'); }
    setBusy(false);
  };
  return (
    <>
      <div className="grid-2">
        <section className="card">
          {session ? (
            <RescueSession session={session} onReset={() => setSession(null)} />
          ) : (
            <>
              <div className="seg rs-mode" role="tablist">
                <button type="button" role="tab" aria-selected={mode === 'ask'} className={mode === 'ask' ? 'on' : ''} onClick={() => setMode('ask')}>Get help now</button>
                <button type="button" role="tab" aria-selected={mode === 'pin'} className={mode === 'pin' ? 'on' : ''} onClick={() => setMode('pin')}>I have a PIN</button>
              </div>
              {mode === 'ask' ? (
                <form className="form" onSubmit={start}>
                  <h2>Start a session</h2>
                  <label>What do you need help with?<textarea rows={4} value={issue} onChange={(e) => setIssue(e.target.value)} placeholder="e.g. Excel add-in won't load" /></label>
                  <button className="btn primary" disabled={busy}><Icon name="headset" size={16} /> {busy ? 'Connecting…' : 'Connect me to an engineer'}</button>
                </form>
              ) : (
                <PinEntry busy={busy} onSubmit={join} />
              )}
            </>
          )}
        </section>
        <section className="card">
          <h2>How it works</h2>
          {mode === 'pin' && !session ? (
            <ol className="steps">
              <li><b>Get your PIN.</b> The engineer on the phone or in Teams reads you a 6-digit PIN.</li>
              <li><b>Enter it here.</b> Aura downloads a small support app tied to that engineer's session.</li>
              <li><b>Run the app.</b> It connects you straight to that engineer. Nothing is installed permanently.</li>
              <li><b>You stay in control.</b> You approve screen view and control separately and can stop at any time.</li>
            </ol>
          ) : (
            <ol className="steps">
              <li><b>Connect.</b> Describe the problem and click connect. You get a 6-digit code.</li>
              <li><b>Run the support app.</b> It opens automatically. Nothing is installed permanently.</li>
              <li><b>Engineer joins.</b> They chat with you first, then ask to view your screen.</li>
              <li><b>You stay in control.</b> You approve screen view and control separately and can stop at any time.</li>
            </ol>
          )}
          <p className="muted">Only enter a PIN you got from Hexaware IT. Never enter one sent to you by someone you don't know.</p>
        </section>
      </div>
      <History q={history} title="Your remote support sessions" empty="You haven't started a remote support session from Aura yet." hideDevice />
    </>
  );
}

// Six single-digit boxes: type, paste the whole PIN, or use arrows / Backspace.
function PinEntry({ busy, onSubmit }) {
  const [d, setD] = useState(Array(6).fill(''));
  const refs = useRef([]);
  const pin = d.join('');
  const focus = (i) => refs.current[Math.max(0, Math.min(5, i))]?.focus();
  useEffect(() => focus(0), []);
  const put = (i, text) => {
    const digits = text.replace(/\D/g, '').slice(0, 6 - i).split('');
    if (!digits.length) return;
    const next = [...d];
    digits.forEach((c, k) => { next[i + k] = c; });
    setD(next);
    focus(i + digits.length);
    if (next.every(Boolean) && !busy) onSubmit(next.join(''));
  };
  const key = (i, e) => {
    if (e.key === 'Backspace') {
      e.preventDefault();
      const next = [...d];
      if (next[i]) next[i] = '';
      else if (i > 0) { next[i - 1] = ''; focus(i - 1); }
      setD(next);
    } else if (e.key === 'ArrowLeft') focus(i - 1);
    else if (e.key === 'ArrowRight') focus(i + 1);
  };
  const submit = (e) => { e.preventDefault(); if (pin.length === 6) onSubmit(pin); };
  return (
    <form className="pin-form" onSubmit={submit}>
      <h2>Enter your PIN</h2>
      <p className="muted hint">Type the 6-digit PIN your support engineer gave you.</p>
      <div className="pin-boxes" onPaste={(e) => { e.preventDefault(); put(0, e.clipboardData.getData('text')); }}>
        {d.map((v, i) => [
          i === 3 && <span key="gap" className="gap" aria-hidden />,
          <input
            key={i}
            ref={(el) => { refs.current[i] = el; }}
            value={v}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={1}
            aria-label={`PIN digit ${i + 1}`}
            onChange={(e) => put(i, e.target.value)}
            onKeyDown={(e) => key(i, e)}
            onFocus={(e) => e.target.select()}
          />,
        ])}
      </div>
      <button className="btn primary" disabled={busy || pin.length < 6}><Icon name="headset" size={16} /> {busy ? 'Connecting…' : 'Connect to my engineer'}</button>
      <button type="button" className="btn ghost" onClick={() => { setD(Array(6).fill('')); focus(0); }} disabled={!pin}>Clear</button>
    </form>
  );
}

// What the user sees while a Rescue session runs. With an API authcode the
// server reports the live status from Rescue (getSession_v3); otherwise the
// page can only say that the support app is downloading.
const STATE_TEXT = {
  starting: ['Starting…', 'A small Rescue app is downloading. Run it to join the queue.'],
  not_started: ['Run the support app', 'A small Rescue app is downloading. Run it to join the queue.'],
  waiting: ["You're in the queue", 'An engineer will pick you up shortly. Keep the Rescue window open.'],
  connecting: ['Connecting…', 'An engineer is connecting to your device.'],
  active: ['Engineer connected', 'You can chat in the Rescue window. You approve screen viewing and control separately.'],
  on_hold: ['On hold', 'The engineer put the session on hold for a moment.'],
  transferring: ['Being transferred', 'Your session is moving to another engineer.'],
  ended: ['Session ended', 'Thanks! If the problem comes back, start a new session.'],
};

function RescueSession({ session, onReset }) {
  const [live, setLive] = useState({ state: session.ref ? 'starting' : 'not_started' });
  useEffect(() => {
    if (!session.ref) return;
    let seen = false; // once Rescue has listed the session, disappearing means it ended
    let stopped = false;
    const tick = async () => {
      try {
        const s = await api(`/remote-support/session/${encodeURIComponent(session.ref)}`);
        if (s.state !== 'not_started') seen = true;
        const next = s.state === 'not_started' && seen ? { state: 'ended' } : s;
        setLive(next);
        if (next.state === 'ended') stopped = true;
      } catch { /* keep the last state */ }
    };
    tick();
    const t = setInterval(() => !stopped && tick(), 4000);
    const stop = setTimeout(() => clearInterval(t), 60 * 60 * 1000);
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [session.ref]);
  const [title, text0] = STATE_TEXT[live.state] || STATE_TEXT.waiting;
  // A PIN session belongs to one engineer, so there is no queue to wait in.
  const text = session.mode === 'pin' && !session.ref ? 'A small Rescue app is downloading. Run it to connect to your engineer.' : text0;
  const tone = live.state === 'active' ? 'good' : live.state === 'ended' ? 'ended' : '';
  return (
    <div className={`session ${tone}`}>
      {live.state !== 'ended' && <span className="pulse-dot" />}
      <h2>{live.state === 'active' && live.technician ? `${live.technician} is helping you` : title}</h2>
      {session.pin && live.state !== 'active' && live.state !== 'ended' && <><p className="muted">Your session code</p><div className="pin">{session.pin.replace(/(\d{3})(\d{3})/, '$1 $2')}</div></>}
      <p>{text}</p>
      {session.ref && live.status && live.state !== 'ended' && <p className="muted">Rescue status: {live.status}</p>}
      {session.joinUrl && ['starting', 'not_started'].includes(live.state) && <a className="btn primary" href={session.joinUrl} target="_blank" rel="noopener">Download the support app again</a>}
      <button className="btn ghost" onClick={onReset}>{live.state === 'ended' ? 'Start a new session' : 'Start over'}</button>
    </div>
  );
}

function IntelEma() {
  const opts = useApi('/remote-support/options');
  return (
    <div className="grid-2">
      <RequestEngineer tool="Intel EMA" contact={opts.data?.ema?.contact} />
      <section className="card">
        <h2>How it works</h2>
        <ol className="steps">
          <li><b>Ask for help.</b> Describe the problem. An engineer picks up your request.</li>
          <li><b>Engineer connects.</b> With Intel vPro, they can reach your device even if Windows won't start.</li>
          <li><b>Read out the code.</b> A consent code appears on your screen. Read it to the engineer to allow the connection.</li>
          <li><b>You stay in control.</b> Nobody can connect without that code.</li>
        </ol>
      </section>
    </div>
  );
}

// Engineers start EMA sessions, so the user raises a request
// (a ServiceNow ticket when connected) or is shown who to contact.
function RequestEngineer({ tool, contact }) {
  const { cfg } = useApp();
  const toast = useToast();
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [ticket, setTicket] = useState(null);
  const canTicket = cfg.integrations.servicenow === 'live';
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      setTicket(await api('/tickets', { method: 'POST', body: { title: `Remote support request (${tool})`, description: issue || 'User asked for a remote support session.', urgency: '2', category: 'inquiry' } }));
    } catch (e) { toast(e.message, 'bad'); }
    setBusy(false);
  };
  return (
    <section className="card">
      {ticket ? (
        <div className="session">
          <span className="pulse-dot" />
          <h2>Request sent</h2>
          <p>Ticket <b>{ticket.number}</b>. An engineer will contact you to start the session.</p>
          <a className="btn ghost" href="#/tickets">View my tickets</a>
        </div>
      ) : canTicket ? (
        <form className="form" onSubmit={send}>
          <h2>Ask for an engineer</h2>
          <label>What do you need help with?<textarea rows={4} value={issue} onChange={(e) => setIssue(e.target.value)} placeholder="e.g. Outlook keeps asking for my password" /></label>
          <button className="btn primary" disabled={busy}><Icon name="headset" size={16} /> {busy ? 'Sending…' : 'Request remote help'}</button>
          {contact && <p className="muted">{contact}</p>}
        </form>
      ) : (
        <>
          <h2>Ask for an engineer</h2>
          <p>{contact || 'Contact the service desk and ask for a remote session.'}</p>
        </>
      )}
    </section>
  );
}
