# Hexaware Aura: steps to finish Nexthink and ServiceNow

Instructions for an assistant helping the user one step at a time. Give **one
step per message**, wait for the user's result (screenshot or pasted output),
then continue. Keep steps short and copy-paste ready.

## Ground rules

- **Never ask for, show, type or store a password, client secret or token**
  in chat. The user pastes secrets into `.env` themselves.
- Do **not** change the Entra/Intune lines in `.env` (`ENTRA_*`, `AUTH_MODE`,
  `INTUNE_*`). They work.
- In `.env`, any value that starts with `#` **must be in double quotes**
  (otherwise it is read as a comment and comes through empty). Never put a
  `# comment` after a value on the same line.
- Editing `.env` does **not** restart the API. To apply a change: in the
  window running Aura press **Ctrl+C**, then `npm run dev`.
- Keep Aura running in one PowerShell window. Do tests in a **second**
  PowerShell window, both opened in the Aura folder (below).

## Setup facts

| Item | Value |
|---|---|
| Aura folder | `C:\Users\inder_2ikvjeg\cloud-paint\hexaware-aura` |
| Aura URL | http://localhost:5173 (API on port 3001) |
| Code branch to pull | `claude/gracious-lamport-ok52ic` |
| User's sign-in (UPN) | `inder@ngxlab.in` |
| ServiceNow | https://ven06942.service-now.com |
| ServiceNow integration user | `aura.integration` (Machine Identity, web service access only, role `itil`) |
| Nexthink portal | https://hexawaretdx.eu.nexthink.cloud |
| Nexthink API URL (`NEXTHINK_API_URL`) | `https://hexawaretdx.api.eu.nexthink.cloud` |
| Test device | `LAPTOP-BVUCM9OC` (in Intune for the user, Nexthink Collector installed) |

The API window prints a line like
`Integrations: entra=live intune=live servicenow=error (credentials rejected) nexthink=live rescue=off`.
"live" means a real API call to that system succeeded. Errors from any page
appear in the same window as red `[api] [GET /...]` lines. Always ask for
that line when something fails.

## Status at hand-off

- Entra ID, Intune: **live**.
- Nexthink: **live**. The device NQL API queries in NEXTHINK-QUERIES.md
  are saved in Nexthink.
- ServiceNow: **error (credentials rejected)**. HTTP 401 for
  `aura.integration`, so the password in `.env` isn't accepted.

---

## Step 1: get the latest code

In the Aura window press **Ctrl+C**, then:

```
cd C:\Users\inder_2ikvjeg\cloud-paint\hexaware-aura
git pull origin claude/gracious-lamport-ok52ic
npm run dev
```

Expect the `Integrations:` line. If `git pull` complains about local
changes, ask the user to paste the message before doing anything else.

## Step 2: point Aura at the saved device queries

The NQL API queries in [NEXTHINK-QUERIES.md](NEXTHINK-QUERIES.md) are already
saved in Nexthink (done 2 Dec 2026). Aura now uses `#device_inventory`
(required) plus `#device_performance_daily`, `#device_cpus`,
`#device_app_crashes`, `#device_system_crashes`, `#device_antiviruses`,
`#device_firewalls`, `#device_remote_actions` and `#remote_action_result`.

`notepad .env` and:
- set `NEXTHINK_DEVICE_QUERY_ID="#device_inventory"` (with quotes);
- delete any `NEXTHINK_HEALTH_QUERIES=` line (no longer used).

Save, restart Aura (Ctrl+C, `npm run dev`).

## Step 3: test Device health

Refresh Aura → left menu **Device health → Nexthink** → LAPTOP-BVUCM9OC → **Re-check**. (Device health → Intune shows the same device from Intune's data.) Expect:
- **Device details**: OS, model, serial, processor, RAM, system drive used,
  last restart, last user.
- Checks: CPU, memory, free disk, boot time, days since restart, crashes,
  antivirus and firewall.
- **Recent problems (7 days)**: crashing apps, if any.

There's no DEX score yet (the ring shows "–"). That's expected.

If a section is missing, ask for `[nexthink] query #...` lines from the Aura
window. They name the query that failed and why. If a value looks wrong
(for example memory at 0% or a drive % over 100), ask the user to run the
direct test below for that query ID and paste the output. It shows the
exact column names and values Nexthink returns.

```
$e=@{}; Get-Content .env | ForEach-Object { if ($_ -match '^\s*(NEXTHINK_[A-Z_]+)\s*=\s*(.*)$') { $e[$matches[1]]=$matches[2].Trim().Trim('"').Trim("'") } }
$b=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($e.NEXTHINK_CLIENT_ID):$($e.NEXTHINK_CLIENT_SECRET)"))
$t=(Invoke-RestMethod -Method Post -Uri "$($e.NEXTHINK_API_URL)/api/v1/token" -Headers @{Authorization="Basic $b"} -ContentType 'application/x-www-form-urlencoded' -Body 'grant_type=client_credentials').access_token
$body=@{queryId='#device_performance_daily'; parameters=@{device_name='LAPTOP-BVUCM9OC'}} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$($e.NEXTHINK_API_URL)/api/v2/nql/execute" -Headers @{Authorization="Bearer $t"; 'x-utc-times'='true'} -ContentType 'application/json' -Body $body | ConvertTo-Json -Depth 6
```

Pass the output on to the developer (the cloud session); don't change code.

## Step 4: (optional) DEX score

Nexthink's DEX score isn't in the saved queries. If wanted, save one more
NQL API query `#device_dex_score`, test it in Investigations first:

```
devices
| where device.name == $device_name
| include dex.scores during past 24h
| compute dex_score = value.avg()
| list device.name, dex_score
```

Then tell the developer, who will wire it in.

## Step 5: real quick fixes (remote actions)

The buttons "Clear Teams cache" and "Fix printing" use example IDs. **Do not
click them** until this step is done.

1. Nexthink: **Remote Actions → Manage remote actions**. Pick 1–2 safe
   actions. For each one, open it, on the **General** tab tick **API**, then
   save. Copy its ID via the row menu, **Copy NQL ID**.
2. `notepad .env` and set (quoted, `id=Button label`, separated by `;`):

```
NEXTHINK_REMOTE_ACTIONS="#the_copied_id=Button label;#another_id=Another label"
```

3. Restart Aura, open Device health, click one button. Expect the toast
   "Fix started on your device." Then check it in Nexthink under the remote
   action's executions.

## Step 6: fix the ServiceNow login

1. ServiceNow: open user **aura.integration**
   (https://ven06942.service-now.com/sys_user_list.do?sysparm_query=user_name=aura.integration).
2. Make sure **Locked out** and **Password needs reset** are unticked
   (**Update** if changed).
3. **Set Password**. Generate one with **only letters and numbers**, copy it,
   **Save Password**.
4. `notepad .env`: put it on the single `SN_PASSWORD="..."` line (keep the
   quotes). There must be exactly one each of `SN_INSTANCE_URL`,
   `SN_AUTH_TYPE`, `SN_USERNAME`, `SN_PASSWORD`, with nothing after the
   values. Expected values:
   `SN_INSTANCE_URL=https://ven06942.service-now.com`, `SN_AUTH_TYPE=basic`,
   `SN_USERNAME=aura.integration`.
5. Restart Aura. Expect `servicenow=live`.

If it still says `credentials rejected`, try a direct test in the second
PowerShell window (it prints only OK or the error):

```
$e=@{}; Get-Content .env | ForEach-Object { if ($_ -match '^\s*(SN_[A-Z_]+)\s*=\s*(.*)$') { $e[$matches[1]]=$matches[2].Trim().Trim('"').Trim("'") } }
$b=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($e.SN_USERNAME):$($e.SN_PASSWORD)"))
try { Invoke-RestMethod -Uri "$($e.SN_INSTANCE_URL)/api/now/table/sys_user?sysparm_limit=1&sysparm_fields=sys_id" -Headers @{Authorization="Basic $b"; Accept='application/json'} | Out-Null; 'SN TEST: OK' } catch { "SN TEST: $($_.ErrorDetails.Message)" }
```

If that also fails while the password is surely right, the instance may
block basic auth for **Machine Identity** users. Check in ServiceNow whether
the user's Identity type allows basic auth (Machine Identity Console), or
ask the user's ServiceNow admin. Report back rather than guessing.

## Step 7: test tickets end to end

1. Aura → **My tickets**: loads without an error (an empty list is fine).
2. **New ticket**: short summary "Aura test ticket", submit.
3. ServiceNow → **Incidents**: the new incident has **Caller = Inderjeet
   Singh (inder@ngxlab.in)** and **Contact type = Self-service**.
4. In ServiceNow add an **Additional comment** on it. In Aura, open the
   ticket: the comment shows in the conversation.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Browser says "Failed to fetch" | Aura API not running. In the Aura window run `npm run dev`. |
| `credentials rejected` | Login refused by that system (wrong or old ID/secret/password). |
| Nexthink `No document found with the ID` | That NQL API query ID isn't saved (Administration → NQL API queries). |
| Nexthink `queryId must not be blank` | A `#` value in `.env` isn't quoted. |
| Device health "Nexthink hasn't seen this device" | No Collector on it, or the name differs from Intune's. |
| "That device is not assigned to you" | Device isn't in Intune with `inder@ngxlab.in` as primary user. |
