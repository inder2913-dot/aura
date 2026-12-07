# Hexaware Aura: connect ServiceNow with OAuth (client credentials)

Instructions for an assistant helping the user one step at a time. Give **one
step per message**, wait for the user's result (screenshot or pasted output),
then continue. Keep steps short and copy-paste ready.

## Ground rules

- **Never ask for, show, type or store a password, client secret or token**
  in chat. The user pastes secrets into `.env` or into secure prompts themselves.
  A Client **ID** is not secret.
- Only touch the `SN_*` lines in `.env`. Leave `ENTRA_*`, `AUTH_MODE`,
  `INTUNE_*`, `NEXTHINK_*`, `RESCUE_*` as they are.
- In `.env`, put the secret in double quotes, with nothing after it on the line.
- Editing `.env` does **not** restart the API: in the window running Aura
  press **Ctrl+C**, then `npm run dev`.
- Keep Aura running in one PowerShell window and run tests in a **second**
  PowerShell window, both in the Aura folder.

## Setup facts

| Item | Value |
|---|---|
| Aura folder | `C:\Users\inder_2ikvjeg\cloud-paint\hexaware-aura` |
| Code branch to pull | `claude/gracious-lamport-ok52ic` |
| ServiceNow instance | https://ven06942.service-now.com |
| Integration user | `aura.integration` (role `itil`; Identity type may be Machine or Human) |
| User's sign-in (must match a sys_user Email) | `inder@ngxlab.in` (exists: Inderjeet Singh) |

Why OAuth: basic auth for `aura.integration` kept returning **401** even with
a freshly generated password, including from a plain PowerShell call outside
Aura. Aura already supports OAuth: `SN_AUTH_TYPE=oauth` makes it POST
`grant_type=client_credentials`, `client_id` and `client_secret` to
`<instance>/oauth_token.do` and send `Authorization: Bearer <token>`.

Aura's API window prints
`Integrations: ... servicenow=live|error (reason) ...`. "live" means a real
ServiceNow API call succeeded. Failures show as red `[api] ...` or
`[status] servicenow: ...` lines. Always ask for those lines when something
fails.

---

## Step 1: allow the client-credentials grant

1. Open https://ven06942.service-now.com/sys_properties_list.do
2. Search **Name** for `glide.oauth.inbound.client.credential.grant_type.enabled`.
3. If it exists: set **Value** = `true` and click **Update**.
   If not: **New** → Name `glide.oauth.inbound.client.credential.grant_type.enabled`,
   Type `true | false`, Value `true` → **Submit**.

## Step 2: check the integration user

Open https://ven06942.service-now.com/sys_user_list.do?sysparm_query=user_name=aura.integration
and confirm:
- **Active** ticked; **Locked out** unticked.
- **Roles** tab includes `itil`.

## Step 3: create Aura's own OAuth client

Don't reuse the OAuth client that Nexthink (or anything else) uses.

1. Go to **System OAuth → Application Registry → New**.
   - Older UI: choose **Create an OAuth API endpoint for external clients**.
   - Newer UI ("New Inbound Integration Experience"): choose
     **OAuth – Client credentials grant**.
2. **Name:** `Hexaware Aura`.
3. **OAuth Application User:** `aura.integration`. This is the account
   Aura's calls run as. If the field isn't visible, configure the form layout
   to add it, or use the newer inbound-integration screen, which asks for it.
4. If there's a **Default grant type** or **Grant types** field, choose
   **Client Credentials**.
5. Leave the client secret auto-generated. **Submit/Save**.
6. Re-open the record. The user copies the **Client ID** and **Client
   secret** (show/copy button) somewhere safe for a minute. Don't paste
   the secret in chat.

## Step 4: test the OAuth client directly (outside Aura)

Second PowerShell window. It asks for the ID and secret (the secret is hidden)
and prints only OK/errors:

```
$id = Read-Host 'Client ID'
$sec = Read-Host 'Client secret (hidden)' -AsSecureString
$s = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
try { $t = Invoke-RestMethod -Method Post -Uri 'https://ven06942.service-now.com/oauth_token.do' -ContentType 'application/x-www-form-urlencoded' -Body @{grant_type='client_credentials'; client_id=$id; client_secret=$s}; "TOKEN: OK (expires in $($t.expires_in)s)" } catch { "TOKEN: $($_.Exception.Message) $($_.ErrorDetails.Message)" }
$s = $null
try { Invoke-RestMethod -Uri 'https://ven06942.service-now.com/api/now/table/sys_user?sysparm_limit=1&sysparm_fields=sys_id' -Headers @{Authorization="Bearer $($t.access_token)"; Accept='application/json'} | Out-Null; 'TABLE API: OK' } catch { "TABLE API: $($_.Exception.Message)" }
```

| Result | Meaning / fix |
|---|---|
| TOKEN OK + TABLE API OK | Go to Step 5. |
| TOKEN 401 / `invalid_client` | Wrong ID/secret, or Step 1's property isn't `true`. |
| TOKEN 400 / `unsupported_grant_type` / `access_denied` | Step 1's property, or the app isn't set to client credentials. |
| TOKEN OK, TABLE API 401 | No **OAuth Application User** set on the app (Step 3.3). |
| TOKEN OK, TABLE API 403 | `aura.integration` lacks `itil` (Step 2). |

## Step 5: put it in `.env` and restart

`notepad .env` and make the `SN_` lines read (one line each, no comments after values):

```
SN_INSTANCE_URL=https://ven06942.service-now.com
SN_AUTH_TYPE=oauth
SN_CLIENT_ID=<the Client ID>
SN_CLIENT_SECRET="<the Client secret>"
```

`SN_USERNAME` / `SN_PASSWORD` can stay or be removed; OAuth ignores them.
Save. In the Aura window: **Ctrl+C**, `git pull origin claude/gracious-lamport-ok52ic`, `npm run dev`.
Expect `servicenow=live` in the `Integrations:` line.

## Step 6: test tickets end to end

1. Aura → **My tickets**: loads without an error (an empty list is fine).
   - "No ServiceNow user found for inder@ngxlab.in": the sys_user Email
     doesn't match the Aura sign-in. Fix the user's Email in ServiceNow.
2. **New ticket** with summary "Aura test ticket" → submit. Expect a ticket number.
3. ServiceNow → **Incidents**: the new incident has **Caller = Inderjeet Singh**
   and **Contact type = Self-service**.
4. In ServiceNow add an **Additional comment** to it. In Aura, open the
   ticket: the comment appears in the conversation.
5. Bonus: Aura → **Remote support → Intune Remote Help** → "Request remote
   help" now creates a ticket too (only if `INTUNE_REMOTE_HELP=true`).

Report the results (screenshots or `[api]` lines) to the developer (the cloud
session). Don't change Aura's code.
