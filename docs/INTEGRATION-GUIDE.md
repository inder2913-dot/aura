# Hexaware Aura: integration guide

Connect one lab at a time. After each one, restart `npm run dev` and check
that its dot in the sidebar's **Connected systems** panel turns green (**live**).

Suggested order: **Entra → Intune → ServiceNow tickets → Nexthink → Rescue →
Walk-up → Virtual Agent.** Entra comes first because every other call is made
on behalf of the signed-in user.

> **Handling credentials.** Tenant IDs, client IDs and instance URLs are not
> secret. Client secrets, passwords and auth codes are. Put those only in your
> local `.env` file (it is git-ignored). In production, use Azure Key Vault or
> App Service settings. Don't paste them into chat, tickets or source code.

---

## 1. Microsoft Entra ID (sign-in + user profile)

One app registration covers the web page (SPA), the Aura API and the Graph
calls.

> **Shortcut:** `scripts\setup-entra.ps1` does steps 1–6 below with the
> Azure CLI and writes `.env` for you. Run it from the `hexaware-aura` folder:
> `powershell -ExecutionPolicy Bypass -File scripts\setup-entra.ps1`

1. **Entra admin center → App registrations → New registration**
   - Name: `Hexaware Aura`
   - Supported account types: *Accounts in this organizational directory only*
   - Redirect URI: platform **Single-page application (SPA)**, value `http://localhost:5173`
     (later also add your production URL, e.g. `https://aura.contoso.com`)
2. Copy the **Application (client) ID** and **Directory (tenant) ID** into
   `ENTRA_CLIENT_ID` and `ENTRA_TENANT_ID`.
3. **Expose an API**
   - Set Application ID URI to `api://<client-id>` (the default).
   - Add a scope: `access_as_user`, who can consent: *Admins and users*.
4. **Certificates & secrets → New client secret** → put the value in
   `ENTRA_CLIENT_SECRET`. (Use a certificate in production.)
5. **API permissions → Add → Microsoft Graph → Application permissions**:

   | Permission | Used for |
   |---|---|
   | `User.Read.All` | profile, manager, photo |
   | `GroupMember.Read.All` | which apps the user is eligible for |
   | `Device.Read.All` | find the device's Entra object for push installs |
   | `DeviceManagementManagedDevices.Read.All` | My devices |
   | `DeviceManagementManagedDevices.PrivilegedOperations.All` | Sync now, run remediation |
   | `DeviceManagementApps.Read.All` | App store |
   | `DeviceManagementConfiguration.Read.All` | compliance policies, device configuration |
   | `DeviceManagementScripts.Read.All` | list Remediation scripts (Self-heal fixes) |
   | `GroupMember.ReadWrite.All` | *only if you use push installs (step 2b)* |

   Then click **Grant admin consent**.
6. In `.env` set `AUTH_MODE=entra`.

**Test:** restart, open http://localhost:5173. You're sent to the Microsoft
sign-in page and come back with your real name, title and photo on the profile page.

Why app-only Graph permissions? Intune's delegated Graph permissions only
work for users who hold an Intune admin role, so end users can't call them
directly. Aura's API calls Graph as itself and **always filters by the
signed-in user's UPN** (see `server/connectors/intune.js`, `assertOwnsDevice`).

---

## 2. Microsoft Intune (devices, apps, remediations)

No extra settings: it uses the Entra app above. Check these in your lab:

### 2a. My devices
Devices show when their **Primary user** in Intune is the signed-in user.

### 2b. App store
Aura lists Windows apps with an **Available** assignment to a group the user
is in (or All Users). **Install** works in one of two ways:

- **Company Portal hand-off (default, no setup).** Aura opens
  `companyportal:ApplicationId=<appId>` and the Windows Company Portal app
  installs it. Company Portal must be installed on the device.
- **One-click push (optional).** For each app create an Entra *device* group,
  e.g. `AURA-Install-PowerBI`, and assign the app to it as **Required**. Add
  `appId=groupId` pairs to `INTUNE_INSTALL_GROUPS`. On Install, Aura adds the
  user's device to the group and triggers a sync. This needs
  `GroupMember.ReadWrite.All`, which is a broad permission. Use it in the lab,
  and plan a narrower design (e.g. an Azure Function that can only touch
  `AURA-Install-*` groups) for production.

### 2c. Self-heal fixes (Remediations)
- Requires Windows Enterprise E3/E5 (or equivalent) licensing.
- Create remediation scripts in **Intune → Devices → Scripts and remediations**
  and assign them to the users' devices. Give them end-user-friendly names and
  descriptions, because those are shown as-is.
- Aura only lists (and only runs) remediations that are **assigned to that
  device**, i.e. ones Intune reports a state for. A newly assigned one shows
  up after the device has checked in and run it once.
- Aura uses Graph **beta**: `deviceHealthScripts` and
  `managedDevices/{id}/initiateOnDemandProactiveRemediation`. Beta APIs can
  change. A `204` from "Run fix" means Intune accepted the request, not that
  the script has already run.

**Test:** My devices shows your lab PC. "Sync now" updates *Last check-in* in
the Intune portal within a few minutes.

**Device health → Intune** (no extra setup): built from what Intune already
collects. That covers compliance state and failing compliance policies,
BitLocker, free disk, last check-in, Microsoft Defender status
(`managedDevices/{id}/windowsProtectionState`, beta) and, if Endpoint
analytics is turned on, its scores and boot/sign-in times
(`userExperienceAnalyticsDeviceScores` and
`userExperienceAnalyticsDevicePerformance`, beta). If one of these is
unavailable, it is logged as `[intune] ...` and left out.

---

## 3. ServiceNow: tickets

### 3a. Users must match
Aura finds the ServiceNow user whose **email** or **user_name** equals the
Entra UPN. Make sure your lab users exist in `sys_user` with that value
(manually, or via Entra provisioning to ServiceNow).

### 3b. Integration account. Pick one:

**Basic auth (quickest for a lab)**
1. Create user `aura.integration`, tick **Web service access only**.
2. Give it the `itil` role (read/write incidents and requested items, read users).
3. `.env`: `SN_AUTH_TYPE=basic`, `SN_USERNAME`, `SN_PASSWORD`, `SN_INSTANCE_URL`.

**OAuth client credentials (better)**
1. **System OAuth → Application Registry → New → Create an OAuth API endpoint
   for external clients.** Set *OAuth Application User* to `aura.integration`.
2. Make sure the system property
   `glide.oauth.inbound.client.credential.grant_type.enabled` is `true`
   (Washington DC release or later).
3. `.env`: `SN_AUTH_TYPE=oauth`, `SN_CLIENT_ID`, `SN_CLIENT_SECRET`.

Aura sets `caller_id` / `requested_for` to the signed-in user and only ever
returns that user's records.

**Test:** create a ticket in Aura; it appears in ServiceNow with the right
caller and contact type *Self-service*. Add a comment in ServiceNow (Additional
comments): it shows in the ticket's conversation in Aura.

Phase 2: set up Entra SSO for ServiceNow and use OAuth with the user's own
identity instead of one integration account.

---

## 4. Nexthink Infinity: device health

1. **Administration → API credentials → New**: OAuth client credentials with
   access to the **NQL API** and **Remote Actions API**. Put them in
   `NEXTHINK_CLIENT_ID` / `NEXTHINK_CLIENT_SECRET`.
2. `NEXTHINK_API_URL` is `https://<instance>.api.<region>.nexthink.cloud`
   (shown with the credentials).
3. **Administration → NQL API queries**: create these queries. Each takes
   `$device_name` (Aura passes the Intune device name). The full NQL is in
   [NEXTHINK-QUERIES.md](NEXTHINK-QUERIES.md).

   | Query ID | Used for | Needed? |
   |---|---|---|
   | `#device_inventory` | Device found, Collector UID (for quick fixes), last seen, OS, model, serial, RAM, last restart and boot time | **required** (override with `NEXTHINK_DEVICE_QUERY_ID`) |
   | `#device_performance_daily` | CPU, memory, system drive (most recent day) | optional |
   | `#device_cpus` | Processor | optional |
   | `#device_app_crashes` | App crashes in the last 7 days, by app | optional |
   | `#device_system_crashes` | Blue screens in the last 7 days | optional |
   | `#device_antiviruses`, `#device_firewalls` | Protection status | optional |
   | `#device_remote_actions` | Recent fixes on the device | optional |
   | `#remote_action_result` (takes `$request_id`) | Follows a quick fix until it finishes | optional |

   A missing optional query is logged in the API window and its section is
   left out. Results are cached for 30 seconds; **Re-check** skips the cache.
   Aura sends `x-utc-times: true` so all times are UTC.
4. **Remote actions**: for each action you want end users to run, enable the
   **API** trigger, then list it in `NEXTHINK_REMOTE_ACTIONS` as
   `"#nql_id;#nql_id2=Own label;…"` (in quotes: an unquoted `#` starts a comment in `.env`).
   The label is optional: Aura reads each action's name and description from
   Nexthink (`GET /api/v1/act/remote-action`, cached 5 minutes) and hides any
   action that isn't enabled for API use. Users can only run actions on the list.
   They appear under **Self-heal fixes → Nexthink** (and as Quick fixes on
   Device health → Nexthink).
   Inputs: for each Windows input Aura sends the value from
   `NEXTHINK_REMOTE_ACTION_PARAMS` (`"action_id.Input=value;…"`), otherwise the
   first allowed value Nexthink lists. An override must be one of the allowed
   values unless the input allows custom values. An action with an input that
   has no value is hidden, with a `[nexthink] remote action …` line in the log.
5. Check the request body for `POST /api/v1/act/execute` against the API docs
   for your tenant. Aura sends `{ "remoteActionId": "...", "params": {}, "devices": ["<collector uid>"], "triggerInfo": { "externalSource": "Hexaware Aura", ... } }`,
   which matches the Remote Actions API reference (devices are Collector UIDs).
6. The API credential's profile needs **Manage all NQL API queries**, and
   remote actions need the **API** checkbox (General tab) to be callable.

**Test:** Device health shows your lab PC's real numbers; Self-heal fixes →
Nexthink lists your actions, and running one shows up in Nexthink's remote
action executions (Aura follows it until it finishes).

---

## 5. GoTo (LogMeIn) Rescue: remote support

Screen viewing and control are handled by the Rescue technician console. The
user approves each one in the Rescue applet. Aura only starts the session.

**Option A: channel link (easiest)**
1. **Admin Center → Channels**: pick a channel, assign it to your technician group.
2. Copy the **channel link** into `RESCUE_CHANNEL_LINK`.
3. Aura adds the user's name (Custom Field 0), issue, UPN and a session
   reference such as `AURA-1A2B3C4D` (Custom Fields 1–3) to the link.
4. Optional, for **live session status** in Aura (in the queue → engineer
   connected → ended): create an API authcode with
   `scripts\rescue-authcode.ps1`, which saves `RESCUE_AUTHCODE`. Aura then
   polls `getSession_v3` for the channel (its ID is the `EntryID` in the
   link; override with `RESCUE_CHANNEL_ID`) and finds the user's session by
   that reference. The account must be able to see the channel's sessions.

**Option B: private PIN sessions (API)**
1. Create a dedicated technician account for Aura.
2. Generate an auth code with the API method `requestAuthCode` and put it in
   `RESCUE_AUTHCODE`.
3. Aura calls `requestPINCode.aspx` with the user's details in custom fields
   `cfield0`–`cfield2`. Name those fields in **Admin Center → Global Settings →
   Custom fields**.
4. Check the response format your account returns. Aura expects `OK` followed
   by the PIN. If yours differs, adjust the parsing in
   `server/connectors/rescue.js`.

**Test:** click *Connect me to an engineer*; the session shows up in the
technician console with the user's name.

### 5b. Intune Remote Help

Requires the Remote Help add-on licence and Remote Help turned on in Intune
(**Tenant administration → Remote Help**). Engineers start sessions, so there
is no end-user API: Aura shows the user how to accept help and lets them
request an engineer (a ServiceNow ticket, if ServiceNow is connected).

`.env`: `INTUNE_REMOTE_HELP=true`, and optionally
`INTUNE_REMOTE_HELP_CONTACT="Call the service desk on ..."`. It shows as live
when Intune is reachable.

### 5c. Intel EMA (vPro)

Engineers connect from the Intel EMA console. Aura explains the consent-code
step and lets the user request an engineer.

`.env`: `INTEL_EMA_URL=https://your-ema-server` and optionally
`INTEL_EMA_CONTACT`. Aura only checks that the server answers (shown as
*not verified*). EMA API calls aren't wired in yet.

---

## 6. ServiceNow Walk-up Experience: tech bar

1. Activate **Walk-up Experience** and create your tech bar locations.
2. Check the locations table name: open `wu_location_queue.list` in your
   instance. If it is named differently, set `SN_WALKUP_LOCATION_TABLE`.
3. Check-in: ServiceNow doesn't publish a REST API for walk-up check-in, so you
   have two options:
   - **No setup:** Aura opens the Walk-up portal (`/walkup`) to finish check-in.
   - **In-app check-in (recommended):** create a **Scripted REST API**, e.g.
     namespace `x_hexa_aura`, resource `POST /walkup/checkin`. It receives
     `{ location, reason, user }` and creates the check-in using the walk-up
     server-side logic in your release (look at the `sn_walkup` script
     includes, such as `WalkUpAPI`, for its check-in function). Return
     `{ number, queuePosition, estimatedWait }`. Set its path in
     `SN_WALKUP_CHECKIN_PATH`. Give `aura.integration` the role that endpoint
     requires.

---

## 7. ServiceNow Virtual Agent + live chat

1. Activate **Virtual Agent**, then set up topics and live-agent hand-off
   (Agent Chat) as usual.
2. Aura shows the web client (`/sn_va_web_client_app_embed.do`) in a frame on
   the *Chat with us* page. For that to work:
   - ServiceNow must allow being framed by Aura's site. Add Aura's URL to the
     instance's allowed frame ancestors (Content Security Policy / X-Frame
     settings for your release).
   - The user must be signed in to ServiceNow. Set up Entra SSO for ServiceNow,
     otherwise the chat opens as a guest or shows a login page. Browsers that
     block third-party cookies can also break the framed session.
3. If framing becomes a problem, use ServiceNow **Engagement Messenger**, the
   chat widget ServiceNow makes for embedding in external sites, and replace
   the iframe in `src/pages/Chat.jsx` with its snippet.

---

## 8. From web app to Windows app

The web app is built so you can take it to Windows without a rewrite:

1. **Now: installable web app.** Aura has a web manifest, so Edge can
   install it as an app (Start menu, own window). Intune can deploy it as a
   *Microsoft Edge* web app / web link.
2. **Next: native shell.** Wrap the same React UI in WebView2 (via Tauri or
   Electron), package it as MSIX/Win32, and deploy it with Intune. You get:
   - silent SSO through the Windows account broker (WAM), so no sign-in prompt,
   - local device facts (free disk, Wi-Fi, battery) even when cloud data is stale,
   - a tray icon and Windows notifications for ticket updates.

---

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Sign-in loop / `AADSTS50011` | Redirect URI in Entra doesn't exactly match the URL in the browser |
| `Token is missing the access_as_user scope` | Scope not exposed (step 1.3) |
| Graph `403` | Permission missing or admin consent not granted |
| No devices | Device's Primary user in Intune isn't the signed-in user |
| `No ServiceNow user found` | `sys_user.email` / `user_name` doesn't equal the UPN |
| Health says "not seen yet" | Nexthink device name differs from the Intune name, or query returns no row |

The API logs every upstream error to the console with the exact call that
failed. Start there.
