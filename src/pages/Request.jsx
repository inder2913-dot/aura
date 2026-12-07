import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../App.jsx';
import { api } from '../api.js';
import { Badge, Icon, Loadable, Modal, PageHead, useApi, useToast } from '../ui.jsx';
import { History, useHistory } from '../history.jsx';

// "Request something": the ServiceNow service catalog (equipment, software licences, access...).
// #/request                -> browse / search
// #/request/<item sys_id>  -> that item's order form
export default function Request({ arg }) {
  const { go } = useApp();
  const cats = useApi('/catalog/categories');
  const hist = useHistory({ types: 'catalog_request' });
  const [category, setCategory] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 300); return () => clearTimeout(t); }, [text]);
  const path = useMemo(() => `/catalog/items?${new URLSearchParams({ ...(category && { category }), ...(q && { q }) })}`, [category, q]);
  const items = useApi(path, [path]);
  const catName = (cats.data || []).find((c) => c.id === category)?.title;

  return (
    <>
      <PageHead title="Request something" sub="Order equipment, software licences and access from the IT service catalog. Requests go to ServiceNow and show in My tickets." source="ServiceNow" />
      <div className="toolbar">
        <label className="search" style={{ flex: 1, maxWidth: 520 }}><Icon name="search" size={16} /><input placeholder="Search, e.g. laptop, Visio, monitor, access" value={text} onChange={(e) => setText(e.target.value)} /></label>
      </div>
      <div className="cat-layout">
        <nav className="card cat-nav" aria-label="Categories">
          <button className={!category ? 'on' : ''} onClick={() => setCategory('')}>All categories</button>
          {(cats.data || []).map((c) => (
            <button key={c.id} className={category === c.id ? 'on' : ''} onClick={() => setCategory(c.id)} title={c.description || undefined}>
              <span>{c.title}</span><small>{c.count}</small>
            </button>
          ))}
          {cats.error && <p className="muted" style={{ padding: 8 }}>{cats.error}</p>}
        </nav>
        <Loadable q={items} label="Loading the catalog…">
          {(r) => r.items.length === 0 ? (
            <div className="empty card">{q ? `Nothing matches "${q}"${catName ? ` in ${catName}` : ''}.` : 'Nothing to request here.'}</div>
          ) : (
            <div className="cat-items">
              {r.items.map((i) => (
                <button key={i.id} className="card cat-item" onClick={() => go(`request/${i.id}`)}>
                  <h3>{i.name}</h3>
                  {i.description && <p>{i.description}</p>}
                  <span className="cat-foot">
                    {i.kind && <Badge tone="info">{i.kind}</Badge>}
                    {!category && i.category && <span>{i.category}</span>}
                    {i.price && <b style={{ marginLeft: 'auto' }}>{i.price}</b>}
                  </span>
                </button>
              ))}
            </div>
          )}
        </Loadable>
      </div>
      <History q={hist} title="Your recent requests" empty="You haven't requested anything from Aura yet." limit={5} hideDevice />
      {arg && <OrderForm id={arg} onClose={() => go('request')} onOrdered={hist.reload} />}
    </>
  );
}

function OrderForm({ id, onClose, onOrdered }) {
  const { go } = useApp();
  const toast = useToast();
  const q = useApi(`/catalog/items/${id}`, [id]);
  const [vals, setVals] = useState({});
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [done, setDone] = useState(null);
  useEffect(() => {
    if (!q.data) return;
    setVals(Object.fromEntries(q.data.fields.filter((f) => f.kind !== 'heading').map((f) => [f.name, f.kind === 'checkbox' ? f.value === 'true' : f.value ?? ''])));
  }, [q.data]);
  const set = (name, v) => setVals((s) => ({ ...s, [name]: v }));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const r = await api(`/catalog/items/${id}/order`, { method: 'POST', body: { quantity: qty, variables: vals, name: q.data.name } });
      setDone(r);
      toast(`Request ${r.request || ''} submitted`);
      onOrdered?.();
    } catch (e2) { setErr(e2.message); }
    setBusy(false);
  };

  return (
    <Modal title={q.data?.name || 'Request'} onClose={onClose} wide>
      <Loadable q={q} label="Loading the request form…">
        {(it) => done ? (
          <div className="order-done">
            <Icon name="check" size={36} />
            <h3>Request submitted</h3>
            <p>{done.item} · request <b className="mono">{done.request}</b>{done.ritm && <> · item <b className="mono">{done.ritm.number}</b></>}</p>
            <p className="muted">You'll get updates in My tickets. If it needs approval, your manager is asked first.</p>
            <div className="form-actions">
              <button className="btn ghost" onClick={onClose}>Request something else</button>
              {done.ritm && <button className="btn primary" onClick={() => go(`tickets/request/${done.ritm.id}`)}>View in My tickets</button>}
            </div>
          </div>
        ) : (
          <form className="form" onSubmit={submit}>
            {it.summary && <p style={{ margin: 0 }}><b>{it.summary}</b></p>}
            {it.description && it.description !== it.summary && <p className="order-desc">{it.description}</p>}
            {(it.price || it.recurring) && (
              <div className="order-price">
                {it.price && <span>Price <b>{it.price}</b></span>}
                {it.recurring && <span>Plus <b>{it.recurring}</b></span>}
              </div>
            )}
            {it.portalOnly ? (
              <>
                <p className="note warn"><Icon name="alert" size={16} /> {it.portalReason} You can request it in the ServiceNow portal.</p>
                <div className="form-actions">
                  <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
                  <a className="btn primary" href={it.portalUrl} target="_blank" rel="noopener noreferrer"><Icon name="arrow" size={16} /> Open in ServiceNow</a>
                </div>
              </>
            ) : (
              <>
                {it.fields.map((f) => <Field key={f.name} f={f} value={vals[f.name]} onChange={(v) => set(f.name, v)} />)}
                {it.showQuantity && (
                  <label style={{ maxWidth: 160 }}>Quantity<input type="number" min={1} max={20} value={qty} onChange={(e) => setQty(Math.min(20, Math.max(1, Number(e.target.value) || 1)))} /></label>
                )}
                {err && <p className="form-error">{err}</p>}
                <div className="form-actions">
                  <a className="btn ghost" href={it.portalUrl} target="_blank" rel="noopener noreferrer" style={{ marginRight: 'auto' }}>Open in ServiceNow</a>
                  <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
                  <button className="btn primary" disabled={busy}><Icon name="bag" size={16} /> {busy ? 'Submitting…' : 'Submit request'}</button>
                </div>
              </>
            )}
          </form>
        )}
      </Loadable>
    </Modal>
  );
}

// One order-form question, drawn from the catalog variable's type.
function Field({ f, value, onChange }) {
  if (f.kind === 'heading') return <h4 className="field-head">{f.label}</h4>;
  const label = <>{f.label}{f.mandatory && <span className="req"> *</span>}</>;
  const help = f.help ? <span className="field-help">{f.help}</span> : null;
  const v = value ?? '';
  const priced = (c) => `${c.label}${c.price ? ` (${String(c.price).startsWith('-') ? '' : '+'}${c.price})` : ''}`;
  switch (f.kind) {
    case 'checkbox':
      return <label className="check"><input type="checkbox" checked={!!value} disabled={f.readOnly} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
    case 'radio':
    case 'yesno':
      return (
        <fieldset className="choice-group" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>{label}</legend>
          {help}
          {f.choices.map((c) => (
            <label key={c.value}><input type="radio" name={f.name} value={c.value} checked={v === c.value} disabled={f.readOnly} required={f.mandatory} onChange={() => onChange(c.value)} />{priced(c)}</label>
          ))}
        </fieldset>
      );
    case 'select':
      return (
        <label>{label}{help}
          <select value={v} disabled={f.readOnly} required={f.mandatory} onChange={(e) => onChange(e.target.value)}>
            <option value="">— Select —</option>
            {f.choices.map((c) => <option key={c.value} value={c.value}>{priced(c)}</option>)}
          </select>
        </label>
      );
    case 'textarea':
      return <label>{label}{help}<textarea rows={3} value={v} readOnly={f.readOnly} required={f.mandatory} onChange={(e) => onChange(e.target.value)} /></label>;
    default: {
      const type = { date: 'date', datetime: 'datetime-local', email: 'email', url: 'url' }[f.kind] || 'text';
      return <label>{label}{help}<input type={type} value={v} readOnly={f.readOnly} required={f.mandatory} onChange={(e) => onChange(e.target.value)} /></label>;
    }
  }
}
