import { useState } from 'react';
import { useApp, Avatar } from '../App.jsx';
import { Badge, Icon, Loadable, NotConnected, PageHead, ago, useApi, useToast } from '../ui.jsx';

// Everything here is read from Microsoft Entra ID. Fields the directory doesn't have are not
// shown (they're listed under "Not set in the directory" so it's clear why they're missing).
const date = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(+d) ? null : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};

export default function Profile() {
  const { me, cfg } = useApp();
  const q = useApi(cfg.integrations.entra === 'off' || cfg.authMode !== 'entra' ? null : '/me/details');
  if (cfg.integrations.entra === 'off' || cfg.authMode !== 'entra') return <><PageHead title="My profile" source="Microsoft Entra ID" /><NotConnected system="Microsoft Entra ID" /></>;
  return (
    <>
      <PageHead title="My profile" sub="From your company directory (Microsoft Entra ID). Ask HR or IT to correct anything that's wrong." source="Microsoft Entra ID" />
      <Loadable q={q} label="Reading your directory profile…">{(p) => <ProfileView p={p} me={me} />}</Loadable>
    </>
  );
}

function ProfileView({ p, me }) {
  const toast = useToast();
  const [allGroups, setAllGroups] = useState(false);
  const copy = (t) => navigator.clipboard?.writeText(t).then(() => toast('Copied'), () => {});

  // [label, value, sub-line, monospace?]
  const work = [
    ['Employee ID', p.employeeId, null, true],
    ['Job title', p.jobTitle],
    ['Department', p.department],
    ['Division', p.division],
    ['Company', p.company],
    ['Cost center', p.costCenter, null, true],
    ['Reporting manager', p.manager?.name, [p.manager?.jobTitle, p.manager?.mail].filter(Boolean).join(' · ') || null],
    ['Employee type', p.employeeType],
    ['Hire date', p.hireDate && date(p.hireDate)],
  ];
  const contact = [
    ['Office location', p.office],
    ['Address', p.address],
    ['Mobile', p.mobile],
    ['Business phone', p.businessPhone],
    ['Usage location', p.usageLocation],
    ['Preferred language', p.language],
  ];
  const account = [
    ['User name', p.upn, null, true],
    ['Account type', p.userType === 'Guest' ? 'Guest' : 'Member', p.source],
    ['Account created', p.created && date(p.created), p.created && ago(p.created)],
    ['Password last changed', p.passwordChanged && date(p.passwordChanged), p.passwordChanged && ago(p.passwordChanged)],
    ['Last sign-in', p.lastSignIn && date(p.lastSignIn), p.lastSignIn && ago(p.lastSignIn)],
  ];
  const missing = [...work, ...contact].filter(([, v]) => !v).map(([l]) => l);
  const groups = p.groups?.names || [];
  const shownGroups = allGroups ? groups : groups.slice(0, 18);

  return (
    <>
      <section className="card prof-head">
        <Avatar me={me || { name: p.name }} size={80} />
        <div className="who">
          <h2>{p.name}</h2>
          {(p.jobTitle || p.department) && <p className="muted">{[p.jobTitle, p.department].filter(Boolean).join(' · ')}</p>}
          {p.mail && <span className="prof-mail"><Icon name="mail" size={14} />{p.mail}<button onClick={() => copy(p.mail)} title="Copy email" aria-label="Copy email"><Icon name="copy" size={13} /></button></span>}
        </div>
        <div className="prof-badges">
          <Badge tone={p.accountEnabled === false ? 'bad' : 'good'}>{p.accountEnabled === false ? 'Account disabled' : 'Active account'}</Badge>
          {p.employeeType && <Badge tone="info">{p.employeeType}</Badge>}
          {p.userType === 'Guest' && <Badge tone="warn">Guest</Badge>}
        </div>
      </section>

      <Tiles title="Work" rows={work} />
      <Tiles title="Contact & location" rows={contact} />
      <Tiles title="Account" rows={account} />

      {(p.licenses || p.signInMethods || p.groups) && (
        <div className="grid-2">
          {p.licenses && (
            <section className="card">
              <h2>Licences <span className="muted" style={{ fontWeight: 400, fontSize: 14 }}>({p.licenses.length})</span></h2>
              {p.licenses.length ? <div className="chips">{p.licenses.map((l) => <span key={l} className="chip">{l}</span>)}</div> : <p className="muted">No licences assigned.</p>}
            </section>
          )}
          {p.signInMethods && (
            <section className="card">
              <h2>Sign-in methods</h2>
              {p.signInMethods.length ? <div className="chips">{p.signInMethods.map((m) => <span key={m} className="chip">{m}</span>)}</div> : <p className="muted">None registered.</p>}
            </section>
          )}
          {p.groups && (
            <section className="card" style={{ gridColumn: '1 / -1' }}>
              <div className="card-head">
                <h2>Groups <span className="muted" style={{ fontWeight: 400, fontSize: 14 }}>({p.groups.count})</span></h2>
                {groups.length > 18 && <button className="btn ghost sm" onClick={() => setAllGroups((v) => !v)}>{allGroups ? 'Show fewer' : `Show all ${groups.length}`}</button>}
              </div>
              {groups.length ? <div className="chips">{shownGroups.map((g) => <span key={g} className="chip">{g}</span>)}</div> : <p className="muted">Not a member of any groups.</p>}
            </section>
          )}
        </div>
      )}

      {missing.length > 0 && <p className="muted prof-missing">Not set in the directory: {missing.join(', ')}.</p>}
    </>
  );
}

function Tiles({ title, rows }) {
  const shown = rows.filter(([, v]) => v);
  if (!shown.length) return null;
  return (
    <section className="card">
      <h2>{title}</h2>
      <div className="prof-tiles">
        {shown.map(([label, value, sub, mono]) => (
          <div key={label} className={`prof-tile ${mono ? 'mono' : ''}`}><small>{label}</small><span>{value}</span>{sub && <em>{sub}</em>}</div>
        ))}
      </div>
    </section>
  );
}
