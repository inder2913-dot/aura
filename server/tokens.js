// Tiny OAuth2 client-credentials helper with in-memory caching.
const cache = new Map();

export async function clientCredentialsToken({ key, url, body, headers = {} }) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now() + 60_000) return hit.token;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(body),
  });
  if (!res.ok) throw new Error(`Token request to ${new URL(url).host} failed: ${res.status} ${await res.text()}`);
  const json = await res.json();
  cache.set(key, { token: json.access_token, expires: Date.now() + (json.expires_in ?? 900) * 1000 });
  return json.access_token;
}

// On-behalf-of (OAuth2 OBO): swap the signed-in user's Aura token for a Microsoft Graph token that
// acts as that user, so Graph only returns what the user can see themselves (used for OneDrive).
// Cached per user until shortly before it expires.
export async function onBehalfOfToken({ tenantId, clientId, clientSecret, userToken, userKey, scope }) {
  const key = `obo:${userKey}:${scope}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now() + 60_000) return hit.token;
  const res = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      client_id: clientId,
      client_secret: clientSecret,
      assertion: userToken,
      scope,
      requested_token_use: 'on_behalf_of',
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = String(json.error_description || '').match(/AADSTS\d+/)?.[0] || json.error || res.status;
    throw Object.assign(new Error(`On-behalf-of token failed: ${code}`), { aadCode: code });
  }
  cache.set(key, { token: json.access_token, expires: Date.now() + (json.expires_in ?? 900) * 1000 });
  return json.access_token;
}
