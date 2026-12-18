// Central configuration. Each integration is "live" only when its settings are
// present; otherwise Aura shows that it is not connected (never sample data).
import 'dotenv/config';

const env = (k, d = '') => (process.env[k] ?? '').trim() || d;
const has = (...keys) => keys.every((k) => env(k));

export const config = {
  port: Number(env('PORT', '3001')),
  authMode: env('AUTH_MODE', 'demo'), // 'demo' | 'entra'

  entra: {
    tenantId: env('ENTRA_TENANT_ID'),
    clientId: env('ENTRA_CLIENT_ID'),
    clientSecret: env('ENTRA_CLIENT_SECRET'),
  },

  servicenow: {
    instance: env('SN_INSTANCE_URL').replace(/\/$/, ''), // https://devXXXX.service-now.com
    authType: env('SN_AUTH_TYPE', 'basic'), // 'basic' | 'oauth'
    username: env('SN_USERNAME'),
    password: env('SN_PASSWORD'),
    clientId: env('SN_CLIENT_ID'),
    clientSecret: env('SN_CLIENT_SECRET'),
    walkupLocationTable: env('SN_WALKUP_LOCATION_TABLE', 'wu_location_queue'),
    walkupCheckinPath: env('SN_WALKUP_CHECKIN_PATH'), // e.g. /api/x_hexa_aura/walkup/checkin
    walkupPortalPath: env('SN_WALKUP_PORTAL_PATH', '/walkup'),
    vaEmbedPath: env('SN_VA_EMBED_PATH', '/sn_va_web_client_app_embed.do'),
    // "Request something": the service catalog Aura shows (default: the out-of-box IT Service Catalog)
    // and the portal used for items Aura can't fully show.
    catalogId: env('SN_CATALOG_ID', 'e0d08b13c3330100c8b837659bba8fb4'),
    portalPath: env('SN_PORTAL_PATH', '/sp'),
    // Knowledge: optional comma-separated knowledge base sys_ids to limit Aura to, and an encoded
    // query that picks the articles shown as FAQs.
    kbIds: env('SN_KB_IDS'),
    kbFaqQuery: env('SN_KB_FAQ_QUERY', 'kb_category.labelLIKEfaq^ORshort_descriptionENDSWITH?'),
    // Major incidents: an encoded query to use instead of Major Incident Management's
    // major_incident_state (used when that plugin isn't active), e.g. priority=1.
    majorIncidentQuery: env('SN_MAJOR_INCIDENT_QUERY'),
  },

  nexthink: {
    baseUrl: env('NEXTHINK_API_URL').replace(/\/$/, ''), // https://<instance>.api.<region>.nexthink.cloud
    clientId: env('NEXTHINK_CLIENT_ID'),
    clientSecret: env('NEXTHINK_CLIENT_SECRET'),
    deviceQueryId: env('NEXTHINK_DEVICE_QUERY_ID', '#device_inventory'),
    remoteActions: env('NEXTHINK_REMOTE_ACTIONS'), // "clear_dns_cache=Fix internet;invoke_intune_policy_synchronization_windows"
    remoteActionParams: env('NEXTHINK_REMOTE_ACTION_PARAMS'), // "action_id.Input=value;..." overrides input values
    // Screen time for "Take a break": NQL API queries taking $device_name (see docs/NEW-FEATURES-SETUP.md).
    screenTimeDayQuery: env('NEXTHINK_SCREEN_TIME_DAY_QUERY', '#aura_screen_time_day'),
    screenTimeWeekQuery: env('NEXTHINK_SCREEN_TIME_WEEK_QUERY', '#aura_screen_time_week'),
  },

  rescue: {
    baseUrl: env('RESCUE_BASE_URL', 'https://secure.logmeinrescue.com').replace(/\/$/, ''),
    authCode: env('RESCUE_AUTHCODE'),
    channelLink: env('RESCUE_CHANNEL_LINK'), // channel URL from Rescue Admin Center
    channelId: env('RESCUE_CHANNEL_ID'), // optional; defaults to the EntryID in the channel link
  },

  ema: {
    // Intel EMA: technicians start KVM/remote sessions from the EMA console.
    url: env('INTEL_EMA_URL').replace(/\/$/, ''), // https://ema.example.com
    contact: env('INTEL_EMA_CONTACT'),
  },

  intune: {
    // Optional: map Intune app id -> Entra group id. "Install" adds the user's
    // device to that group (which has a Required assignment) and triggers a sync.
    installGroups: env('INTUNE_INSTALL_GROUPS'), // "appId=groupId;appId=groupId"
    uninstallGroups: env('INTUNE_UNINSTALL_GROUPS'), // same format; groups with an Uninstall assignment
  },
};

export const live = {
  entra: config.authMode === 'entra' && has('ENTRA_TENANT_ID', 'ENTRA_CLIENT_ID'),
  graph: has('ENTRA_TENANT_ID', 'ENTRA_CLIENT_ID', 'ENTRA_CLIENT_SECRET'),
  servicenow:
    !!config.servicenow.instance &&
    (config.servicenow.authType === 'oauth'
      ? has('SN_CLIENT_ID', 'SN_CLIENT_SECRET')
      : has('SN_USERNAME', 'SN_PASSWORD')),
  nexthink: has('NEXTHINK_API_URL', 'NEXTHINK_CLIENT_ID', 'NEXTHINK_CLIENT_SECRET'),
  rescue: !!(config.rescue.authCode || config.rescue.channelLink),
  ema: !!config.ema.url,
};

export const parsePairs = (s) =>
  Object.fromEntries(
    (s || '')
      .split(';')
      .map((p) => p.split('=').map((x) => x.trim()))
      .filter(([k, v]) => k && v),
  );
