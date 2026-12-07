// Microsoft Graph (app-only). Used for Entra user profile and all Intune calls.
import { config } from '../config.js';
import { clientCredentialsToken } from '../tokens.js';

const token = () =>
  clientCredentialsToken({
    key: 'graph',
    url: `https://login.microsoftonline.com/${config.entra.tenantId}/oauth2/v2.0/token`,
    body: {
      grant_type: 'client_credentials',
      client_id: config.entra.clientId,
      client_secret: config.entra.clientSecret,
      scope: 'https://graph.microsoft.com/.default',
    },
  });

export async function graph(path, { method = 'GET', body, version = 'v1.0', raw = false } = {}) {
  const res = await fetch(`https://graph.microsoft.com/${version}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await token()}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ConsistencyLevel: 'eventual',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  if (!res.ok) throw new Error(`Graph ${method} ${path} -> ${res.status}: ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

export async function getUserProfile(oid) {
  const u = await graph(
    `/users/${oid}?$select=id,displayName,givenName,jobTitle,department,mail,userPrincipalName,officeLocation,mobilePhone,businessPhones,employeeId,companyName,city,country`,
  );
  let manager = null;
  try {
    const m = await graph(`/users/${oid}/manager?$select=displayName,mail`);
    manager = { name: m.displayName, mail: m.mail };
  } catch {}
  return {
    id: u.id,
    name: u.displayName,
    firstName: u.givenName,
    jobTitle: u.jobTitle,
    department: u.department,
    mail: u.mail,
    upn: u.userPrincipalName,
    office: u.officeLocation,
    phone: u.mobilePhone || u.businessPhones?.[0],
    employeeId: u.employeeId,
    company: u.companyName,
    location: [u.city, u.country].filter(Boolean).join(', '),
    manager,
  };
}

// Full profile for the My profile page. Everything comes from Entra ID; anything the directory
// doesn't have (or Aura isn't allowed to read) is left out, never filled in.
// Optional parts need extra Graph permissions and are skipped quietly without them:
//   last sign-in -> AuditLog.Read.All (+ Entra ID P1), sign-in methods -> UserAuthenticationMethod.Read.All.
const SKU = {
  SPE_E3: 'Microsoft 365 E3', SPE_E5: 'Microsoft 365 E5', SPB: 'Microsoft 365 Business Premium', O365_BUSINESS_PREMIUM: 'Microsoft 365 Business Standard',
  O365_BUSINESS_ESSENTIALS: 'Microsoft 365 Business Basic', ENTERPRISEPACK: 'Office 365 E3', ENTERPRISEPREMIUM: 'Office 365 E5', STANDARDPACK: 'Office 365 E1',
  DEVELOPERPACK_E5: 'Microsoft 365 E5 Developer', EMS: 'Enterprise Mobility + Security E3', EMSPREMIUM: 'Enterprise Mobility + Security E5',
  INTUNE_A: 'Microsoft Intune Plan 1', AAD_PREMIUM: 'Microsoft Entra ID P1', AAD_PREMIUM_P2: 'Microsoft Entra ID P2', Microsoft_365_Copilot: 'Microsoft 365 Copilot',
  VISIOCLIENT: 'Visio Plan 2', PROJECTPROFESSIONAL: 'Project Plan 3', POWER_BI_PRO: 'Power BI Pro', POWER_BI_STANDARD: 'Power BI (free)', FLOW_FREE: 'Power Automate (free)',
  TEAMS_EXPLORATORY: 'Teams Exploratory', 'Microsoft_Teams_Enterprise_New': 'Microsoft Teams Enterprise', WIN10_VDA_E3: 'Windows Enterprise E3', WIN_DEF_ATP: 'Defender for Endpoint P2',
  MCOEV: 'Teams Phone Standard', EXCHANGESTANDARD: 'Exchange Online Plan 1', RIGHTSMANAGEMENT: 'Azure Information Protection P1',
};
const METHOD = {
  '#microsoft.graph.passwordAuthenticationMethod': 'Password', '#microsoft.graph.microsoftAuthenticatorAuthenticationMethod': 'Microsoft Authenticator',
  '#microsoft.graph.phoneAuthenticationMethod': 'Phone', '#microsoft.graph.fido2AuthenticationMethod': 'Security key (FIDO2)',
  '#microsoft.graph.windowsHelloForBusinessAuthenticationMethod': 'Windows Hello for Business', '#microsoft.graph.emailAuthenticationMethod': 'Email',
  '#microsoft.graph.softwareOathAuthenticationMethod': 'Authenticator app (code)', '#microsoft.graph.temporaryAccessPassAuthenticationMethod': 'Temporary Access Pass',
  '#microsoft.graph.platformCredentialAuthenticationMethod': 'Platform SSO', '#microsoft.graph.passkeyAuthenticationMethod': 'Passkey',
};
const tryGraph = (path, opts) => graph(path, opts).catch(() => null);

export async function getUserDetails(oid) {
  const fields = [
    'id', 'displayName', 'givenName', 'surname', 'jobTitle', 'department', 'mail', 'userPrincipalName', 'officeLocation', 'mobilePhone', 'businessPhones',
    'employeeId', 'employeeType', 'employeeHireDate', 'employeeOrgData', 'companyName', 'streetAddress', 'city', 'state', 'postalCode', 'country',
    'usageLocation', 'preferredLanguage', 'accountEnabled', 'createdDateTime', 'lastPasswordChangeDateTime', 'onPremisesSyncEnabled', 'onPremisesSamAccountName', 'userType',
  ].join(',');
  const [u, m, lic, groups, signIn, methods] = await Promise.all([
    graph(`/users/${oid}?$select=${fields}`),
    tryGraph(`/users/${oid}/manager?$select=displayName,mail,jobTitle`),
    tryGraph(`/users/${oid}/licenseDetails?$select=skuPartNumber`),
    tryGraph(`/users/${oid}/transitiveMemberOf/microsoft.graph.group?$select=displayName,securityEnabled,groupTypes&$top=200&$count=true`),
    tryGraph(`/users/${oid}?$select=signInActivity`),
    tryGraph(`/users/${oid}/authentication/methods`),
  ]);
  const address = [u.streetAddress, u.city, u.state, u.postalCode, u.country].filter(Boolean).join(', ');
  return {
    name: u.displayName,
    firstName: u.givenName,
    lastName: u.surname,
    jobTitle: u.jobTitle,
    department: u.department,
    mail: u.mail,
    upn: u.userPrincipalName,
    accountEnabled: u.accountEnabled,
    userType: u.userType, // Member | Guest
    employeeId: u.employeeId,
    employeeType: u.employeeType,
    hireDate: u.employeeHireDate,
    costCenter: u.employeeOrgData?.costCenter || null,
    division: u.employeeOrgData?.division || null,
    company: u.companyName,
    office: u.officeLocation,
    address: address || null,
    mobile: u.mobilePhone,
    businessPhone: u.businessPhones?.[0] || null,
    usageLocation: u.usageLocation,
    language: u.preferredLanguage,
    created: u.createdDateTime,
    passwordChanged: u.lastPasswordChangeDateTime,
    source: u.onPremisesSyncEnabled ? `Synced from on-premises AD${u.onPremisesSamAccountName ? ` (${u.onPremisesSamAccountName})` : ''}` : 'Cloud-only account',
    manager: m ? { name: m.displayName, mail: m.mail, jobTitle: m.jobTitle } : null,
    licenses: lic ? lic.value.map((l) => SKU[l.skuPartNumber] || l.skuPartNumber.replace(/_/g, ' ')) : null,
    groups: groups ? { count: groups['@odata.count'] ?? groups.value.length, names: groups.value.map((g) => g.displayName).filter(Boolean).sort((a, b) => a.localeCompare(b)) } : null,
    lastSignIn: signIn?.signInActivity ? (signIn.signInActivity.lastSuccessfulSignInDateTime || signIn.signInActivity.lastSignInDateTime || null) : undefined,
    signInMethods: methods ? [...new Set(methods.value.map((x) => METHOD[x['@odata.type']] || x['@odata.type'].replace('#microsoft.graph.', '').replace(/AuthenticationMethod$/, '')))] : null,
  };
}

export async function getUserPhoto(oid) {
  const res = await graph(`/users/${oid}/photos/96x96/$value`, { raw: true });
  if (!res.ok) return null;
  return { type: res.headers.get('content-type'), data: Buffer.from(await res.arrayBuffer()) };
}

export async function getUserGroupIds(oid) {
  const ids = [];
  let next = `/users/${oid}/transitiveMemberOf/microsoft.graph.group?$select=id&$top=999`;
  while (next) {
    const page = await graph(next);
    ids.push(...page.value.map((g) => g.id));
    next = page['@odata.nextLink']?.replace('https://graph.microsoft.com/v1.0', '');
  }
  return ids;
}
