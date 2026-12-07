<#
  Creates (or updates) the Aura self-heal remediations in Intune and assigns them
  to a pilot device group, so they show up in Aura -> Self-heal fixes -> Intune.

  Run from this folder in Windows PowerShell or PowerShell 7:
    powershell -ExecutionPolicy Bypass -File .\Deploy-AuraRemediations.ps1

  You sign in interactively as an Intune admin (nothing is stored).
  Safe to run again: existing remediations with the same name are updated, not duplicated.

  Only update the scripts of existing remediations (no new assignment, so nothing runs on the
  devices until someone clicks the fix in Aura), for example just the Edge fix:
    powershell -ExecutionPolicy Bypass -File .\Deploy-AuraRemediations.ps1 -Only edge-cache -UpdateScriptsOnly
#>
param(
    [string[]]$DeviceNames = @('LAPTOP-BVUCM9OC', 'DESKTOP-HA7K2CG'),
    [string]$GroupName = 'AURA-SelfHeal-Pilot',
    [int]$FirstRunInMinutes = 10,
    [string[]]$Only = @(),          # file prefixes to deploy, e.g. edge-cache, chrome-cache
    [switch]$UpdateScriptsOnly      # update script content of existing remediations; skip group + assignment
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

$fixes = @(
    @{ Name = 'Clear Edge browser cache'; File = 'edge-cache'
       Description = 'Closes Microsoft Edge and clears its cache. Bookmarks, passwords, history and sign-ins are kept. Save anything open in Edge first.' },
    @{ Name = 'Clear Chrome browser cache'; File = 'chrome-cache'
       Description = 'Closes Google Chrome and clears its cache. Bookmarks, passwords, history and sign-ins are kept. Save anything open in Chrome first.' },
    @{ Name = 'Fix Microsoft Teams (clear cache)'; File = 'teams-cache'
       Description = 'Closes Teams, clears its cache and reopens it. Helps when Teams is slow, blank or will not load chats. Your chats and files are not affected.' },
    @{ Name = 'Fix Outlook (clear temporary files)'; File = 'outlook-cache'
       Description = 'Closes Outlook, clears its temporary files and reopens it. Your mail and address suggestions are kept.' },
    @{ Name = 'Free up space (clear temporary files)'; File = 'temp-files'
       Description = 'Deletes old temporary files (older than 2 days) to free up disk space. Files in use are skipped.' }
)

if ($Only.Count) {
    $fixes = @($fixes | Where-Object { $Only -contains $_.File })
    if (-not $fixes.Count) { throw "Nothing matches -Only $($Only -join ', '). Use: edge-cache, chrome-cache, teams-cache, outlook-cache, temp-files" }
}

# --- Sign in to Microsoft Graph ------------------------------------------------
if (-not (Get-Module -ListAvailable -Name Microsoft.Graph.Authentication)) {
    Write-Host 'Installing the Microsoft.Graph.Authentication module for your user...'
    Install-Module Microsoft.Graph.Authentication -Scope CurrentUser -Force -AllowClobber
}
Import-Module Microsoft.Graph.Authentication
Connect-MgGraph -NoWelcome -Scopes @(
    'DeviceManagementScripts.ReadWrite.All',
    'DeviceManagementManagedDevices.Read.All',
    'Group.ReadWrite.All',
    'Device.Read.All'
)
$ctx = Get-MgContext
Write-Host "Signed in as $($ctx.Account) to tenant $($ctx.TenantId)" -ForegroundColor Cyan

function Graph($Method, $Uri, $Body) {
    if ($Body) {
        $json = $Body | ConvertTo-Json -Depth 10
        return Invoke-MgGraphRequest -Method $Method -Uri $Uri -Body $json -ContentType 'application/json'
    }
    return Invoke-MgGraphRequest -Method $Method -Uri $Uri
}
function Esc([string]$s) { $s.Replace("'", "''") }

# --- Pilot group with the lab devices -------------------------------------------
if (-not $UpdateScriptsOnly) {
$g = (Graph GET "https://graph.microsoft.com/v1.0/groups?`$filter=displayName eq '$(Esc $GroupName)'&`$select=id,displayName").value | Select-Object -First 1
if (-not $g) {
    $nick = ($GroupName -replace '[^A-Za-z0-9]', '')
    $g = Graph POST 'https://graph.microsoft.com/v1.0/groups' @{
        displayName     = $GroupName
        description     = 'Devices that get the Aura self-heal remediations (pilot).'
        mailEnabled     = $false
        mailNickname    = $nick
        securityEnabled = $true
    }
    Write-Host "Created group $GroupName ($($g.id))" -ForegroundColor Green
    Start-Sleep -Seconds 5
} else {
    Write-Host "Using existing group $GroupName ($($g.id))"
}

foreach ($dn in $DeviceNames) {
    $devs = (Graph GET "https://graph.microsoft.com/v1.0/devices?`$filter=displayName eq '$(Esc $dn)'&`$select=id,displayName,deviceId").value
    if (-not $devs) { Write-Warning "Device $dn not found in Entra ID - skipped"; continue }
    foreach ($d in $devs) {
        try {
            Graph POST "https://graph.microsoft.com/v1.0/groups/$($g.id)/members/`$ref" @{ '@odata.id' = "https://graph.microsoft.com/v1.0/directoryObjects/$($d.id)" } | Out-Null
            Write-Host "Added $dn ($($d.id)) to $GroupName" -ForegroundColor Green
        } catch {
            if ("$_" -match 'already exist') { Write-Host "$dn ($($d.id)) is already in $GroupName" }
            else { Write-Warning "Could not add $dn ($($d.id)): $_" }
        }
    }
}

}

# --- Remediations ---------------------------------------------------------------
$existing = @()
$uri = 'https://graph.microsoft.com/beta/deviceManagement/deviceHealthScripts?$select=id,displayName'
while ($uri) {
    $page = Graph GET $uri
    $existing += $page.value
    $uri = $page.'@odata.nextLink'
}

$first = (Get-Date).AddMinutes($FirstRunInMinutes)
$results = @()
foreach ($f in $fixes) {
    $detect = [IO.File]::ReadAllText((Join-Path $here "$($f.File)-detect.ps1"))
    $remed = [IO.File]::ReadAllText((Join-Path $here "$($f.File)-remediate.ps1"))
    $body = @{
        '@odata.type'               = '#microsoft.graph.deviceHealthScript'
        displayName                 = $f.Name
        description                 = $f.Description
        publisher                   = 'Hexaware DEX (Aura)'
        version                     = '1.1'
        runAsAccount                = 'user'
        runAs32Bit                  = $false
        enforceSignatureCheck       = $false
        detectionScriptContent      = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($detect))
        remediationScriptContent    = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($remed))
        roleScopeTagIds             = @('0')
    }
    $match = $existing | Where-Object { $_.displayName -eq $f.Name } | Select-Object -First 1
    if ($UpdateScriptsOnly -and -not $match) { Write-Warning "Not in Intune yet, skipped: $($f.Name) (run without -UpdateScriptsOnly to create it)"; continue }
    if ($match) {
        Graph PATCH "https://graph.microsoft.com/beta/deviceManagement/deviceHealthScripts/$($match.id)" $body | Out-Null
        $id = $match.id
        Write-Host "Updated remediation: $($f.Name)" -ForegroundColor Green
    } else {
        $id = (Graph POST 'https://graph.microsoft.com/beta/deviceManagement/deviceHealthScripts' $body).id
        Write-Host "Created remediation: $($f.Name)" -ForegroundColor Green
    }

    if ($UpdateScriptsOnly) {
        Write-Host '  Script updated only (assignment unchanged; runs when started from Aura)'
        $results += [pscustomobject]@{ Remediation = $f.Name; Id = $id }
        continue
    }
    # Run once on the pilot devices so each reports a state (Aura lists only remediations with a state).
    Graph POST "https://graph.microsoft.com/beta/deviceManagement/deviceHealthScripts/$id/assign" @{
        deviceHealthScriptAssignments = @(
            @{
                target               = @{ '@odata.type' = '#microsoft.graph.groupAssignmentTarget'; groupId = $g.id }
                runRemediationScript = $true
                runSchedule          = @{
                    '@odata.type' = '#microsoft.graph.deviceHealthScriptRunOnceSchedule'
                    interval      = 1
                    date          = $first.ToString('yyyy-MM-dd')
                    time          = $first.ToString('HH:mm:ss')
                    useUtc        = $false
                }
            }
        )
    } | Out-Null
    Write-Host "  Assigned to $GroupName, first run around $($first.ToString('HH:mm')) device time"
    $results += [pscustomobject]@{ Remediation = $f.Name; Id = $id }
}

Write-Host ''
$results | Format-Table -AutoSize
Write-Host 'Done. Devices pick these up at their next Intune check-in (Aura "Sync now" speeds this up).' -ForegroundColor Cyan
Write-Host 'They appear in Aura -> Self-heal fixes -> Intune once each device has run them once.' -ForegroundColor Cyan
