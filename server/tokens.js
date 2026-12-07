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
