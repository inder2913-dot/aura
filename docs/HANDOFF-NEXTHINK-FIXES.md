# Hexaware Aura: Self-heal fixes → Nexthink (remote actions)

Instructions for an assistant helping the user one step at a time. Give **one
step per message**, wait for the user's result (screenshot or pasted output),
then continue. Keep steps short and copy-paste ready.

## Ground rules

- **Never ask for, show, type or store a password, client secret or token** in
  chat. The PowerShell below reads the Nexthink credential from `.env` and
  never prints it.
- In `.env`, only touch the `NEXTHINK_REMOTE_ACTIONS` and
  `NEXTHINK_REMOTE_ACTION_PARAMS` lines. Leave `ENTRA_*`, `AUTH_MODE`,
  `INTUNE_*`, `SN_*`, `RESCUE_*` and the other `NEXTHINK_*` lines as they are.
- One line per setting, values in double quotes, nothing after the closing
  quote. If a setting appears twice, the last one wins: keep only one.
- Editing `.env` does **not** restart the API: in the window running Aura press
  **Ctrl+C**, then `npm run dev`.
- Keep Aura running in one PowerShell window and run tests in a **second**
  PowerShell window, both in the Aura folder.
- Don't change Aura's code, and don't change Nexthink library actions (for
  example their allowed input values) without asking the user. Report results
  to the developer (the cloud session).

## Setup facts

| Item | Value |
|---|---|
| Aura folder | `C:\Users\inder_2ikvjeg\cloud-paint\hexaware-aura` |
| Code branch to pull | `claude/gracious-lamport-ok52ic` |
| Nexthink portal | https://hexawaretdx.eu.nexthink.cloud |
| Aura page | **Self-heal fixes → Nexthink** (`#/fixes/nexthink`) |

How Aura uses remote actions:
- `NEXTHINK_REMOTE_ACTIONS` is the **allowlist**: remote action IDs separated
  by `;`, each optionally `=Button label`. Users can only run these.
- Aura reads each action from Nexthink (`GET /api/v1/act/remote-action`,
  cached 5 minutes), shows its name and description, and **hides it** if API
  is off, the ID isn't found, or an input has no usable value. Each reason is
  logged in the Aura window as `[nexthink] remote action <id>: ...`.
- **Inputs:** for each Windows input, Aura sends the value from
  `NEXTHINK_REMOTE_ACTION_PARAMS` (`"action_id.InputName=value;..."`), or else
  the **first** allowed value Nexthink lists. On startup it logs
  `[nexthink] remote action <id> inputs: {...}`: that's exactly what it will send.

Done so far (2026-12-03), in the Nexthink portal:

| Action ID | API | Inputs |
|---|---|---|
| `clear_dns_cache` | On | none |
| `invoke_intune_policy_synchronization_windows` | On | none |
| `clear_microsoft_teams_work_or_school_cache` | On | 2 campaign IDs (fixed values) |
| `clear_microsoft_edge_settings_windows` | On | 2 campaign IDs, BrowsingHistory, Cache, Cookies, FullUserDataRemoval |
| `clear_outlook_autocomplete_cache_windows` | On | 1 campaign ID |
| `clear_chrome_settings` | On | Cache/Cookies/History only allow `False`, so it clears nothing. **Left out.** |
| `reset_print_spooler_windows` | Off (locked by a local schedule) | **Left out**, by the user's choice. |

---

## Step 1: check the input names and their allowed values

Second PowerShell window, in the Aura folder:

```powershell
$e=@{}; Get-Content .env | ? { $_ -match '^\s*(NEXTHINK_\w+)\s*=\s*"?([^"]*)"?\s*$' } | % { $e[$matches[1]]=$matches[2].Trim() }
$b=[Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("$($e.NEXTHINK_CLIENT_ID):$($e.NEXTHINK_CLIENT_SECRET)"))
$t=(Invoke-RestMethod -Method Post -Uri "$($e.NEXTHINK_API_URL)/api/v1/token" -Headers @{Authorization="Basic $b"} -Body @{grant_type='client_credentials'}).access_token
$want='clear_microsoft_teams_work_or_school_cache','clear_microsoft_edge_settings_windows','clear_outlook_autocomplete_cache_windows'
(Invoke-RestMethod -Uri "$($e.NEXTHINK_API_URL)/api/v1/act/remote-action" -Headers @{Authorization="Bearer $t"}) | ? { $want -contains $_.id } | % { $a=$_.id; $_.scriptInfo.inputs | % { [pscustomobject]@{ Action=$a; Id=$_.id; Name=$_.name; Options=($_.options -join ' | '); Custom=$_.allowCustomValue } } } | Format-Table -AutoSize -Wrap
```

(The brackets around `Invoke-RestMethod` matter in Windows PowerShell 5.1. A
401 means the token expired: run the `$t=...` line again.)

Ask the user to paste the table. Check two things and report them to the
developer:
- whether **Id** and **Name** are the same for each input (Aura sends **Id**);
- for Edge, the **first** option of BrowsingHistory, Cache, Cookies and
  FullUserDataRemoval (Step 2 sets these explicitly anyway).

## Step 2: update `.env`

`notepad .env`. Make these two lines read exactly like this (each one line):

```
NEXTHINK_REMOTE_ACTIONS="clear_dns_cache=Fix internet / DNS;invoke_intune_policy_synchronization_windows=Sync my device settings;clear_microsoft_teams_work_or_school_cache=Fix Teams;clear_microsoft_edge_settings_windows=Clear Edge cache;clear_outlook_autocomplete_cache_windows=Fix Outlook address suggestions"
NEXTHINK_REMOTE_ACTION_PARAMS="clear_microsoft_edge_settings_windows.BrowsingHistory=False;clear_microsoft_edge_settings_windows.Cache=true;clear_microsoft_edge_settings_windows.Cookies=true;clear_microsoft_edge_settings_windows.FullUserDataRemoval=False"
```

The Edge settings clear cache and cookies, and keep history and the profile.
If Step 1 showed different input **Ids** for Edge (for example
`Clear_Cache`), use those Ids after the dot instead. Save.

## Step 3: pull the latest code and restart Aura

In the window running Aura: **Ctrl+C**, then:

```
git pull origin claude/gracious-lamport-ok52ic
```

```
npm run dev
```

Expect `nexthink=live` in the `Integrations:` line. Open Aura → **Self-heal
fixes → Nexthink** once (that loads the list), then ask the user to paste
every `[nexthink] remote action ...` line from the Aura window:
- `... inputs: {...}`: shows the values Aura will send. Check Edge shows
  Cache and Cookies `true`, BrowsingHistory and FullUserDataRemoval `False`.
- `... not enabled for API use` / `not found` / `is not allowed` /
  `has no value`: that action is hidden. Fix the cause or report it.

## Step 4: test in Aura

1. Aura → **Self-heal fixes → Nexthink**. Pick the device that has the
   Nexthink Collector (`LAPTOP-BVUCM9OC` or `DESKTOP-HA7K2CG`).
2. Expect 5 fixes: Fix internet / DNS, Sync my device settings, Fix Teams,
   Clear Edge cache, Fix Outlook address suggestions.
3. Run **Fix internet / DNS** first (the safest). The button shows
   *Starting…*, *Running…*, then *Done* (up to ~3 minutes).
4. Then run **Clear Edge cache**. Teams, Edge and Outlook may show a Nexthink
   campaign asking the user to close the app (only if that campaign is
   published in Nexthink).
5. In Nexthink, check each action's executions show the run, triggered from
   **Hexaware Aura**, with status success.

| Result | Meaning / fix |
|---|---|
| "No Nexthink fixes are offered yet" | `.env` line wrong, or Aura not restarted; see the `[nexthink]` lines. |
| Fewer than 5 fixes | See the `[nexthink] remote action ...` line for the missing one. |
| "isn't reporting to Nexthink yet" / "Device not found in Nexthink" | Pick the device with the Collector. |
| Error toast mentioning 400 and a parameter | Nexthink wants the input **Name** rather than **Id**, or a different value. Send the toast and Step 1's table to the developer. |
| Error toast with 403 | The Nexthink API credential's profile needs permission to run remote actions (**Administration → Profiles**). |
| Stays *Running…* then "still running" | Device offline, or waiting on the campaign. Check the execution in Nexthink. |

Ask for a screenshot of the page, the Nexthink execution status, and any red
`[api]` or `[nexthink]` lines.
