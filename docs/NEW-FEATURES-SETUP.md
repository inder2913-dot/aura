# New features: setup

Four features added in December 2026: **Knowledge**, **Service status** (major incidents), **Take a break** (screen time) and **My files** (OneDrive). The code is in Aura. Each feature needs a one-time setup in the system behind it, listed below.

## 1. Knowledge (ServiceNow knowledge base)

Works with the existing ServiceNow connection. Nothing to switch on.

- Shows only articles every employee may read: published, not expired, no "Can read" user criteria on the article, and not in a knowledge base that has "Can read" user criteria. Aura uses a service account, so it doesn't show anything restricted.
- The ServiceNow account Aura uses (SN_USERNAME or the OAuth client) must be able to:
  - read `kb_knowledge`, `kb_category`, `kb_uc_can_read_mtom` and `sys_attachment`
  - create `kb_use` (view counts) and `kb_feedback` ("Was this helpful?")
  - use the Aggregate (stats) API
- Optional settings (Render → Environment):
  - `SN_KB_IDS`: comma-separated knowledge base sys_ids to limit Aura to.
  - `SN_KB_FAQ_QUERY`: encoded query for the FAQ list. The default is articles in a category whose name contains "FAQ", or whose title ends with "?".

## 2. Service status (major incidents)

Works with the existing ServiceNow connection.

- With **Major Incident Management** active (plugin `com.snc.incident.mim`), Aura shows incidents with `major_incident_state = accepted`. Without it, Aura shows priority 1 (critical) incidents. To activate it on the instance, go to System Definition → Plugins → Major Incident Management.
- Updates come from the major incident's **Additional comments** (customer-visible). Work notes are never shown.
- "I'm affected too" creates an incident for the user, with **Parent incident** set to the major incident.
- The ServiceNow account must be able to read `incident`, `sys_journal_field` and `sys_dictionary`, and to create `incident`.
- Optional: `SN_MAJOR_INCIDENT_QUERY` (an encoded query, e.g. `priority=1^category=network`) decides which incidents count as major.

## 3. Take a break (screen time from Nexthink)

When Aura is hosted, screen time comes from Nexthink. Its collector records keyboard and mouse activity per session (`session.events` → `user_interaction_time`). When Aura runs on the PC itself, the on-device tracker is still used.

In Nexthink, go to **Administration → NQL API queries** and save these two queries. Run each in Investigations first to check it returns rows.

**ID: `#aura_screen_time_day`**
```
session.events during past 24h
| where device.name == $device_name
| summarize active = user_interaction_time.sum() by 15min
```

**ID: `#aura_screen_time_week`**
```
session.events during past 7d
| where device.name == $device_name
| summarize active = user_interaction_time.sum() by 1d
```

- The Nexthink API credentials Aura already uses must be allowed to run these queries.
- If you save them under other IDs, set `NEXTHINK_SCREEN_TIME_DAY_QUERY` and `NEXTHINK_SCREEN_TIME_WEEK_QUERY`.
- Rules: a 15-minute step with less than 5 minutes of use counts as time away (a break). Nexthink data arrives about 5 to 15 minutes late.
- Reminders (in-app message, Windows notification and chime) work while Aura is open in a browser tab or as an installed app.

## 4. My files (OneDrive)

Aura reads OneDrive **as the signed-in user** (OAuth on-behalf-of). Users only see their own files, and Aura stores nothing.

In Entra ID, go to **App registrations → Aura (client ID in ENTRA_CLIENT_ID) → API permissions**:
1. **Add a permission → Microsoft Graph → Delegated permissions → Files.Read.All**.
2. **Grant admin consent** for the tenant.
3. Make sure the app still has a valid client secret. It's the same `ENTRA_CLIENT_SECRET` Aura already uses.

Until consent is granted, the page says OneDrive isn't connected yet.

Microsoft retired Graph's `/me/drive/recent` and `/sharedWithMe` APIs in November 2026. "Recent" uses Microsoft Search (also covered by Files.Read.All), and there is no "Shared with me" view.
