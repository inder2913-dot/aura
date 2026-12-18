import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../App.jsx';
import { api } from '../api.js';
import { ErrorBox, Icon, PageHead, Spinner, useApi, useToast } from '../ui.jsx';

// #/files                   My files (top level of the user's OneDrive)
// #/files/my/<a>/<b>        a folder, by its path
// #/files/recent            recently changed files
// #/files/search/<text>     search
// Read live from Microsoft Graph as the signed-in user; Aura stores nothing.

const VIEW_KEY = 'aura.files.view';
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const dec = (p) => p.split('/').map((s) => { try { return decodeURIComponent(s); } catch { return s; } }).join('/');

export default function Files({ arg }) {
  const { go } = useApp();
  const [mode, ...rest] = (arg || '').split('/');
  const tab = mode === 'recent' ? 'recent' : mode === 'search' ? 'search' : 'my';
  const path = tab === 'my' ? dec(rest.join('/')) : '';
  const text = tab === 'search' ? dec(rest.join('/')) : '';
  const [box, setBox] = useState(text);
  useEffect(() => setBox(text), [text]);
  const [view, setView] = useState(() => { try { return localStorage.getItem(VIEW_KEY) || 'list'; } catch { return 'list'; } });
  const pickView = (v) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* ignore */ } };
  const drive = useApi('/files/drive');

  if (drive.error && /access to OneDrive|permission|Files\.Read|OneDrive isn't set up/i.test(drive.error)) {
    return (<><Head drive={null} /><div className="card not-connected"><span className="nc-icon"><Icon name="cloud" size={22} /></span><div><h3>{/isn't set up/.test(drive.error) ? 'Your OneDrive isn\'t ready yet' : 'OneDrive isn\'t connected yet'}</h3><p className="muted">{drive.error}</p></div></div></>);
  }
  if (drive.notConnected) return (<><Head drive={null} /><ErrorBox error={`${drive.notConnected} is not connected yet.`} /></>);

  return (
    <>
      <Head drive={drive.data} />
      <div className="toolbar od-toolbar">
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={tab === 'my'} className={tab === 'my' ? 'on' : ''} onClick={() => go('files')}>My files</button>
          <button role="tab" aria-selected={tab === 'recent'} className={tab === 'recent' ? 'on' : ''} onClick={() => go('files/recent')}>Recent</button>
        </div>
        <form className="search wide" role="search" onSubmit={(e) => { e.preventDefault(); if (box.trim()) go(`files/search/${enc(box.trim())}`); }}>
          <Icon name="search" size={16} /><input value={box} onChange={(e) => setBox(e.target.value)} placeholder="Search your files" aria-label="Search your files" />
        </form>
        <div className="seg" role="radiogroup" aria-label="View">
          <button role="radio" aria-checked={view === 'list'} className={view === 'list' ? 'on' : ''} onClick={() => pickView('list')} title="List"><Icon name="list" size={16} /></button>
          <button role="radio" aria-checked={view === 'grid'} className={view === 'grid' ? 'on' : ''} onClick={() => pickView('grid')} title="Tiles"><Icon name="grid" size={16} /></button>
        </div>
      </div>
      {tab === 'my' && <Folder path={path} view={view} />}
      {tab === 'recent' && <Flat src="/files/recent" view={view} empty="No recently changed files." title="Recent" />}
      {tab === 'search' && <Flat src={`/files/search?q=${encodeURIComponent(text)}`} view={view} empty={`Nothing found for "${text}".`} title={`Results for "${text}"`} />}
    </>
  );
}

function Head({ drive }) {
  const q = drive?.quota;
  const pct = q?.total ? Math.min(100, (q.used / q.total) * 100) : null;
  return (
    <PageHead title="My files" sub="Your OneDrive, right here. Open, find and download your files." source="OneDrive">
      {q && (
        <div className="od-quota" title={`${size(q.used)} of ${size(q.total)} used`}>
          <span>{size(q.used)} of {size(q.total)} used</span>
          <span className={`od-quota-bar ${pct > 90 ? 'bad' : pct > 75 ? 'warn' : ''}`}><i style={{ width: `${Math.max(1, pct)}%` }} /></span>
        </div>
      )}
      {drive?.webUrl && <a className="btn ghost sm" href={drive.webUrl} target="_blank" rel="noreferrer"><Icon name="external" size={16} /> Open OneDrive</a>}
    </PageHead>
  );
}

function Folder({ path, view }) {
  const q = useApi(`/files/folder?path=${encodeURIComponent(path)}`, [path]);
  const [sort, setSort] = useState({ by: 'name', desc: false });
  const parts = path ? path.split('/') : [];
  const items = useMemo(() => sorted(q.data?.items || [], sort), [q.data, sort]);
  return (
    <section className="card od-card">
      <nav className="od-crumbs" aria-label="Folder path">
        <a href="#/files">My files</a>
        {parts.map((p, n) => (
          <span key={n}><span aria-hidden> › </span>{n === parts.length - 1 ? <b aria-current="page">{p}</b> : <a href={`#/files/my/${enc(parts.slice(0, n + 1).join('/'))}`}>{p}</a>}</span>
        ))}
      </nav>
      {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : !q.data ? <Spinner label="Opening folder…" /> : items.length === 0 ? <p className="muted od-empty">This folder is empty.</p> : (
        <Items items={items} view={view} sort={sort} setSort={setSort} folderLink={(i) => `#/files/my/${enc([...parts, i.name].join('/'))}`} />
      )}
      {q.data?.more && <p className="muted">Showing the first 500 items. <a href={q.data.webUrl} target="_blank" rel="noreferrer">Open this folder in OneDrive</a> to see everything.</p>}
    </section>
  );
}

function Flat({ src, view, empty, title }) {
  const q = useApi(src, [src]);
  const [sort, setSort] = useState({ by: 'modified', desc: true });
  const items = useMemo(() => sorted(q.data?.items || [], sort), [q.data, sort]);
  return (
    <section className="card od-card">
      <div className="card-head"><h2>{title}</h2></div>
      {q.error ? <ErrorBox error={q.error} onRetry={q.reload} /> : !q.data ? <Spinner label="Loading…" /> : items.length === 0 ? <p className="muted od-empty">{empty}</p> : (
        <Items items={items} view={view} sort={sort} setSort={setSort} showWhere folderLink={(i) => (i.parent != null ? `#/files/my/${enc([i.parent, i.name].filter(Boolean).join('/'))}` : i.webUrl)} />
      )}
    </section>
  );
}

function Items({ items, view, sort, setSort, folderLink, showWhere }) {
  const toast = useToast();
  const download = async (i) => {
    try {
      const r = await api(`/files/items/${encodeURIComponent(i.id)}/download`);
      const a = document.createElement('a');
      a.href = r.url; a.download = r.name; a.rel = 'noreferrer';
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { toast(e.message, 'bad'); }
  };
  const openProps = (i) => (i.isFolder ? { href: folderLink(i), ...(folderLink(i).startsWith('http') ? { target: '_blank', rel: 'noreferrer' } : {}) } : { href: i.webUrl, target: '_blank', rel: 'noreferrer' });
  const th = (by, label, cls = '') => (
    <th className={cls} aria-sort={sort.by === by ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button className="od-sort" onClick={() => setSort({ by, desc: sort.by === by ? !sort.desc : by !== 'name' })}>{label}{sort.by === by && <span aria-hidden>{sort.desc ? ' ↓' : ' ↑'}</span>}</button>
    </th>
  );

  if (view === 'grid') {
    return (
      <div className="od-grid">
        {items.map((i) => (
          <div key={i.id} className="od-tile">
            <a {...openProps(i)} className="od-tile-main" title={i.name}>
              <span className="od-thumb">{i.thumb && !i.isFolder ? <img src={i.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <FileIcon kind={i.kind} size={40} />}</span>
              <span className="od-tile-name">{i.name}</span>
              <small className="muted">{i.isFolder ? `${i.childCount ?? 0} item${i.childCount === 1 ? '' : 's'}` : `${when(i.modified)} · ${size(i.size)}`}</small>
            </a>
            {!i.isFolder && <button className="icon-btn od-dl" onClick={() => download(i)} aria-label={`Download ${i.name}`} title="Download"><Icon name="download" size={16} /></button>}
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="table-card od-table-wrap">
      <table className="table od-table">
        <thead><tr>{th('name', 'Name')}{th('modified', 'Modified')}<th className="hide-sm">Modified by</th>{th('size', 'File size', 'hide-sm')}<th aria-label="Actions" /></tr></thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td><a {...openProps(i)} className="od-name"><FileIcon kind={i.kind} /><span>{i.name}{showWhere && i.parent ? <small className="muted">{`My files/${i.parent}`}</small> : null}</span></a></td>
              <td className="muted">{when(i.modified)}</td>
              <td className="muted hide-sm">{i.modifiedBy || '—'}</td>
              <td className="muted hide-sm">{i.isFolder ? `${i.childCount ?? 0} item${i.childCount === 1 ? '' : 's'}` : size(i.size)}</td>
              <td className="od-actions">{!i.isFolder && <button className="icon-btn" onClick={() => download(i)} aria-label={`Download ${i.name}`} title="Download"><Icon name="download" size={16} /></button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// OneDrive-style coloured file icons (a page with a coloured band and the app's letter).
const KIND = {
  folder: ['#f5b400', null], word: ['#185abd', 'W'], excel: ['#107c41', 'X'], powerpoint: ['#c43e1c', 'P'], onenote: ['#7719aa', 'N'],
  pdf: ['#d13438', 'PDF'], image: ['#0078d4', null], video: ['#8764b8', null], audio: ['#e3008c', null], archive: ['#6b6b6b', 'ZIP'], text: ['#605e5c', 'TXT'], code: ['#038387', '</>'], file: ['#8a8886', null],
};
function FileIcon({ kind, size: s = 22 }) {
  const [color, label] = KIND[kind] || KIND.file;
  if (kind === 'folder') {
    return <svg width={s} height={s} viewBox="0 0 24 24" aria-hidden="true"><path d="M2 6a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" fill={color} /><path d="M2 9h20v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" fill="#ffc83d" /></svg>;
  }
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 2h10l5 5v15H5z" fill="var(--surface)" stroke={color} strokeWidth="1.4" />
      <path d="M15 2v5h5" fill="none" stroke={color} strokeWidth="1.4" />
      {label ? <><rect x="3" y="11" width={label.length > 1 ? 15 : 10} height="8" rx="1.5" fill={color} /><text x={label.length > 1 ? 10.5 : 8} y="17.2" textAnchor="middle" fontSize={label.length > 2 ? 4.6 : 6} fontWeight="700" fill="#fff" fontFamily="system-ui, sans-serif">{label}</text></>
        : <rect x="8" y="12" width="9" height="6" rx="1" fill={color} opacity=".85" />}
    </svg>
  );
}

function sorted(items, { by, desc }) {
  const dir = desc ? -1 : 1;
  const val = (i) => (by === 'size' ? i.size ?? -1 : by === 'modified' ? Date.parse(i.modified) || 0 : i.name.toLowerCase());
  return [...items].sort((a, b) => (a.isFolder !== b.isFolder ? (a.isFolder ? -1 : 1) : val(a) < val(b) ? -dir : val(a) > val(b) ? dir : 0));
}
function size(b) {
  if (b == null) return '—';
  const u = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let n = b; let k = 0;
  while (n >= 1024 && k < u.length - 1) { n /= 1024; k += 1; }
  return k === 0 ? `${n} ${u[k]}` : `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[k]}`;
}
function when(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const mins = (Date.now() - d) / 60_000;
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${Math.round(mins)} minutes ago`;
  if (mins < 24 * 60 && d.getDate() === new Date().getDate()) return `${Math.round(mins / 60)} hours ago`;
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
