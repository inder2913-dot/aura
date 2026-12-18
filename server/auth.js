// Validates the Entra ID access token the SPA sends, and puts the user on req.user.
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config, live } from './config.js';

// Used only when AUTH_MODE=demo (no sign-in). Has no identity, so no
// per-user data is ever returned for it.
const DEMO_USER = { oid: null, upn: '', name: 'Not signed in', demo: true };

let jwks;

export async function requireUser(req, res, next) {
  if (!live.entra) {
    if (config.authMode === 'entra') {
      return res.status(500).json({ error: 'AUTH_MODE=entra but ENTRA_TENANT_ID / ENTRA_CLIENT_ID are missing' });
    }
    req.user = DEMO_USER;
    return next();
  }
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) return res.status(401).json({ error: 'Sign in required' });

  const { tenantId, clientId } = config.entra;
  jwks ??= createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`));
  try {
    const { payload } = await jwtVerify(m[1], jwks, {
      issuer: [`https://login.microsoftonline.com/${tenantId}/v2.0`, `https://sts.windows.net/${tenantId}/`],
      audience: [clientId, `api://${clientId}`],
    });
    if (!String(payload.scp || '').split(' ').includes('access_as_user')) {
      return res.status(403).json({ error: 'Token is missing the access_as_user scope' });
    }
    req.user = {
      oid: payload.oid,
      upn: payload.preferred_username || payload.upn || payload.unique_name,
      name: payload.name,
      deviceId: payload.deviceid || null, // Entra device ID, when the sign-in carried the device's identity
      token: m[1], // kept only for on-behalf-of calls (OneDrive); never logged or returned
    };
    next();
  } catch (e) {
    res.status(401).json({ error: 'Invalid token', detail: e.code || e.message });
  }
}
