import { useState } from 'react';
import { api } from '../api.js';
import { Badge, Icon, Loadable, PageHead, ago, useApi, useToast } from '../ui.jsx';
import { History, useHistory, when } from '../history.jsx';

export default function Devices() {
  const q = useApi('/devices');
  const hist = useHistory({ types: 'device_sync' });
  const lastSync = (d) => (hist.data?.items || []).find((e) => e.device?.id === d.id || e.meta?.deviceId === d.id);
  return (
    <>
      <PageHead title="My devices" sub="Devices registered to you and managed by Intune." source="Microsoft Intune" />
      <Loadable q={q} label="Fetching your devices from Intune…">
        {(devices) => devices.length === 0 ? <div className="card empty">No managed devices found for your account.</div> : (
          <div className="device-grid">{[...devices].sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0)).map((d) => <DeviceCard key={d.id} d={d} last={lastSync(d)} onSynced={hist.reload} />)}</div>
        )}
      </Loadable>
      <History q={hist} title="Sync requests" empty="You haven't asked a device to sync from Aura yet." limit={5} />
    </>
  );
}

function DeviceCard({ d, last, onSynced }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const used = d.storageTotalGb ? Math.round(100 - (d.storageFreeGb / d.storageTotalGb) * 100) : null;
  const sync = async () => {
    setBusy(true);
    try { toast((await api(`/devices/${d.id}/sync`, { method: 'POST', body: { deviceName: d.name } })).message); onSynced?.(); } catch (e) { toast(e.message, 'bad'); }
    setBusy(false);
  };
  return (
    <section className="card device">
      <div className="device-top">
        <span className="device-icon"><Icon name="laptop" size={26} /></span>
        <div><h2>{d.name}{d.current && <span className="badge info this-device">This device</span>}</h2><p className="muted">{d.model?.toLowerCase().startsWith((d.manufacturer || '').toLowerCase()) ? d.model : `${d.manufacturer} ${d.model}`}</p></div>
        <Badge tone={d.compliance === 'compliant' ? 'good' : 'bad'}>{d.compliance === 'compliant' ? 'Compliant' : 'Not compliant'}</Badge>
      </div>
      <dl className="specs">
        <dt>Operating system</dt><dd>{d.os}</dd>
        <dt>Serial number</dt><dd className="mono">{d.serial || '—'}</dd>
        <dt>Encryption</dt><dd>{d.encrypted ? 'On (BitLocker / FileVault)' : 'Off'}</dd>
        <dt>Ownership</dt><dd style={{ textTransform: 'capitalize' }}>{d.ownership}</dd>
        <dt>Last check-in</dt><dd>{ago(d.lastSync)}</dd>
        {last && <><dt>Last sync request</dt><dd>{when(last.createdAt)} · {last.statusText || last.status}</dd></>}
      </dl>
      {used != null && (
        <div className="meter-wrap">
          <div className="meter-label"><span>Storage</span><span>{d.storageFreeGb} GB free of {d.storageTotalGb} GB</span></div>
          <div className="meter"><span style={{ width: `${used}%` }} className={used > 90 ? 'bad' : used > 75 ? 'warn' : ''} /></div>
        </div>
      )}
      {d.compliance !== 'compliant' && <p className="note warn"><Icon name="shield" size={16} /> This device doesn't meet company policy, so some apps may be blocked. Sync it, then check Company Portal for what to fix.</p>}
      <div className="card-actions">
        <button className="btn ghost" onClick={sync} disabled={busy}><Icon name="sync" size={16} /> {busy ? 'Requesting…' : 'Sync now'}</button>
        <a className="btn ghost" href="#/health">Health check</a>
      </div>
    </section>
  );
}
