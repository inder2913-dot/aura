// OneDrive ("My files"): the signed-in user's own OneDrive, read AS that user.
//
// Aura swaps the user's sign-in token for a Graph token on their behalf (OBO), so Graph only
// returns files the user can open themselves. Needs the delegated Microsoft Graph permission
// Files.Read.All on Aura's app registration, with admin consent (see docs/NEW-FEATURES-SETUP.md).
// Nothing is stored: listings are read live and downloads go straight from Microsoft to the browser.
import { config } from '../config.js';
import { onBehalfOfToken } from '../tokens.js';

const SCOPE = 'https://graph.microsoft.com/.default';
const SELECT = 'id,name,size,webUrl,lastModifiedDateTime,createdDateTime,lastModifiedBy,folder,file,parentReference,package,shared';

const CONSENT = new Set(['AADSTS65001', 'consent_required', 'AADSTS65004', 'invalid_grant']);
async function me(user, path, { method = 'GET', body, headers = {} } = {}) {
  if (!user.token) throw Object.assign(new Error('Sign in to see your files.'), { status: 401 });
  let token;
  try {
    token = await onBehalfOfToken({ ...config.entra, userToken: user.token, userKey: user.oid, scope: SCOPE });
  } catch (e) {
    console.error(`[onedrive] ${e.message}`);
    if (CONSENT.has(e.aadCode)) {
      throw Object.assign(new Error("Aura hasn't been given access to OneDrive yet. An administrator needs to grant the Files.Read.All permission to Aura in Microsoft Entra ID."), { status: 403, code: 'consent' });
    }
    throw Object.assign(new Error('Microsoft sign-in for OneDrive failed. Try signing out of Aura and back in.'), { status: 401 });
  }
  const res = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 404) {
    const t = await res.text();
    console.error(`[onedrive] ${path.split('?')[0]} -> 404 ${t.slice(0, 300)} | ${tokenInfo(token)}`);
    // The drive itself missing: OneDrive was never opened (not provisioned yet) or there's no licence.
    if (/^\/me\/drive(\?|\/root(\/children)?(\?|$)|$)/.test(path) || /mysite|ResourceNotFound/i.test(t)) {
      throw Object.assign(new Error("Your OneDrive isn't set up yet. Open OneDrive once at onedrive.com (sign in with your work account) so Microsoft creates it, then come back. If it still doesn't appear, Aura may not have been granted OneDrive access yet (Files.Read.All in Entra), or your account may not have a OneDrive licence: ask IT."), { status: 404, code: 'nodrive' });
    }
    throw Object.assign(new Error("That file or folder wasn't found. It may have been moved or deleted."), { status: 404 });
  }
  if (res.status === 403) {
    const t = await res.text();
    console.error(`[onedrive] ${path.split('?')[0]} -> 403 ${t.slice(0, 200)}`);
    throw Object.assign(new Error("Aura doesn't have permission to read your OneDrive. An administrator needs to grant Files.Read.All to Aura."), { status: 403, code: 'consent' });
  }
  if (!res.ok) throw new Error(`Graph ${method} ${path.split('?')[0]} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.status === 204 ? null : res.json();
}

// For diagnosing: who the Graph token is for and which permissions it carries (never the token itself).
function tokenInfo(token) {
  try {
    const p = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return `token for ${p.upn || p.preferred_username || p.unique_name || 'unknown'}, permissions: ${p.scp || '(none)'}`;
  } catch { return 'token not readable'; }
}

const kind = (i) => {
  if (i.folder || i.package) return 'folder';
  const ext = (i.name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  const map = {
    word: ['doc', 'docx', 'docm', 'dotx', 'rtf', 'odt'], excel: ['xls', 'xlsx', 'xlsm', 'csv', 'ods'], powerpoint: ['ppt', 'pptx', 'pptm', 'odp'],
    pdf: ['pdf'], image: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'heic', 'svg', 'tif', 'tiff'], video: ['mp4', 'mov', 'avi', 'wmv', 'mkv', 'webm'],
    audio: ['mp3', 'wav', 'm4a', 'wma', 'aac'], archive: ['zip', '7z', 'rar', 'tar', 'gz'], text: ['txt', 'md', 'log', 'json', 'xml'], onenote: ['one', 'onetoc2'],
    code: ['js', 'ts', 'py', 'ps1', 'cs', 'java', 'html', 'css', 'sql'],
  };
  return Object.entries(map).find(([, exts]) => exts.includes(ext))?.[0] || 'file';
};

const parentOf = (i) => {
  const p = i.parentReference?.path;
  if (!p || !/^\/drive\/root:?/.test(p)) return null; // unknown (search results) or outside My files
  try { return decodeURIComponent(p.replace(/^\/drive\/root:?\/?/, '')); } catch { return p.replace(/^\/drive\/root:?\/?/, ''); }
};
const shape = (i) => ({
  id: i.id,
  driveId: i.parentReference?.driveId || null,
  name: i.name,
  kind: kind(i),
  isFolder: !!(i.folder || i.package),
  childCount: i.folder?.childCount ?? null,
  size: i.size ?? null,
  modified: i.lastModifiedDateTime,
  modifiedBy: i.lastModifiedBy?.user?.displayName || null,
  webUrl: i.webUrl,
  shared: !!i.shared,
  thumb: i.thumbnails?.[0]?.medium?.url || i.thumbnails?.[0]?.small?.url || null,
  // Folder this item is in, inside "My files" ("" = top level, null = not known), for links.
  parent: parentOf(i),
});

// Path inside My files -> Graph address. Each segment is encoded; ".." and empty segments are dropped.
const segs = (p) => String(p || '').split('/').map((s) => s.trim()).filter((s) => s && s !== '.' && s !== '..').slice(0, 30);
const addr = (p) => (segs(p).length ? `/me/drive/root:/${segs(p).map(encodeURIComponent).join('/')}:` : '/me/drive/root');

export async function drive(user) {
  const d = await me(user, '/me/drive?$select=id,webUrl,quota,owner,driveType');
  return {
    webUrl: d.webUrl,
    owner: d.owner?.user?.displayName || null,
    quota: d.quota ? { used: d.quota.used, total: d.quota.total, remaining: d.quota.remaining, deleted: d.quota.deleted, state: d.quota.state } : null,
  };
}

export async function folder(user, path) {
  const [self, kids] = await Promise.all([
    segs(path).length ? me(user, `${addr(path)}?$select=${SELECT}`) : null,
    me(user, `${addr(path)}/children?$top=500&$select=${SELECT}&$expand=thumbnails($select=medium,small)`),
  ]);
  if (self && !self.folder && !self.package) throw Object.assign(new Error("That isn't a folder."), { status: 400 });
  return { path: segs(path).join('/'), webUrl: self?.webUrl || null, items: (kids.value || []).map(shape), more: !!kids['@odata.nextLink'] };
}

export async function search(user, text) {
  const t = String(text || '').replace(/['\n\r]/g, ' ').trim().slice(0, 100);
  if (!t) return { items: [] };
  const r = await me(user, `/me/drive/root/search(q='${encodeURIComponent(t)}')?$top=50&$select=${SELECT}`);
  return { items: (r.value || []).map(shape) };
}

// Recently changed files in the user's OneDrive (Microsoft Search; Graph's old /recent API was retired).
export async function recent(user) {
  const r = await me(user, '/search/query', {
    method: 'POST',
    body: {
      requests: [{
        entityTypes: ['driveItem'],
        query: { queryString: `IsDocument:true AND Path:"${(await drive(user)).webUrl}"` },
        sortProperties: [{ name: 'lastModifiedDateTime', isDescending: true }],
        fields: ['id', 'name', 'size', 'webUrl', 'lastModifiedDateTime', 'lastModifiedBy', 'parentReference', 'file'],
        from: 0,
        size: 30,
      }],
    },
  });
  const hits = r.value?.[0]?.hitsContainers?.[0]?.hits || [];
  return { items: hits.map((h) => h.resource).filter((i) => i?.name).map(shape) };
}

// A short-lived download link straight from Microsoft (no file passes through Aura).
export async function download(user, id) {
  if (!/^[A-Za-z0-9!._-]{5,200}$/.test(String(id))) throw Object.assign(new Error('File not found'), { status: 404 });
  const i = await me(user, `/me/drive/items/${encodeURIComponent(id)}?$select=id,name,file,@microsoft.graph.downloadUrl`);
  if (!i.file) throw Object.assign(new Error('Only files can be downloaded.'), { status: 400 });
  return { name: i.name, url: i['@microsoft.graph.downloadUrl'] };
}
