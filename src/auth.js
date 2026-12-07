// Entra ID sign-in (MSAL, auth code + PKCE). In demo mode nothing here runs.
import { createStandardPublicClientApplication, InteractionRequiredAuthError } from '@azure/msal-browser';

let msal = null;
let scope = null;

export async function initAuth(cfg) {
  if (cfg.authMode !== 'entra') return { name: 'Not signed in', demo: true };
  scope = cfg.scope;
  msal = await createStandardPublicClientApplication({
    auth: {
      clientId: cfg.clientId,
      authority: `https://login.microsoftonline.com/${cfg.tenantId}`,
      redirectUri: window.location.origin,
    },
    cache: { cacheLocation: 'sessionStorage' },
  });
  const result = await msal.handleRedirectPromise();
  const account = result?.account || msal.getAllAccounts()[0];
  if (!account) {
    await msal.loginRedirect({ scopes: [scope] });
    return null; // navigating away
  }
  msal.setActiveAccount(account);
  return { name: account.name, upn: account.username };
}

export async function getToken() {
  if (!msal) return null;
  try {
    return (await msal.acquireTokenSilent({ scopes: [scope] })).accessToken;
  } catch (e) {
    if (e instanceof InteractionRequiredAuthError) await msal.acquireTokenRedirect({ scopes: [scope] });
    throw e;
  }
}

export const signOut = () => msal?.logoutRedirect();
