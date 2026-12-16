param([switch]$Activate, [switch]$StartTest)
$ErrorActionPreference = 'Stop'

# This installer creates only the separate observation audit task. It never
# repairs, replaces, or reschedules either collection task or the legacy app.
$AuditTaskName = 'AlphaFlow Observation Audit'
$CollectionNames = @('AlphaFlow Observation Collector', 'AlphaFlow Morning Refresh')
$Distro = 'Ubuntu-24.04'
$LinuxUser = 'michael'
$CollectorRoot = '/home/michael/alphaflow-observation-collector'
$SetupDir = Join-Path $env:LOCALAPPDATA 'AlphaFlowObservationCollector'
$CollectorLauncher = Join-Path $SetupDir 'scheduled-launcher.ps1'
$AuditLauncher = Join-Path $SetupDir 'audit-launcher.ps1'
$PowerShellExe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$WslExe = Join-Path $env:WINDIR 'System32\wsl.exe'

if ($StartTest -and -not $Activate) { throw '-StartTest requires -Activate. No task was changed.' }
if ((Get-TimeZone).Id -ne 'Taipei Standard Time') { throw 'Expected Taipei Standard Time. No system timezone or task was changed.' }
if (-not (Test-Path -LiteralPath $WslExe) -or -not (Test-Path -LiteralPath $CollectorLauncher)) { throw 'The existing observation collector installation was not found.' }

$CollectionTasks = @($CollectionNames | ForEach-Object { Get-ScheduledTask -TaskName $_ -TaskPath '\' })
$Principal = $CollectionTasks[0].Principal
foreach ($Task in $CollectionTasks) {
    if (@($Task.Actions).Count -ne 1 -or $Task.Actions[0].Execute -ne $PowerShellExe -or
        $Task.Actions[0].Arguments -ne "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$CollectorLauncher`"") {
        throw "Unexpected action on $($Task.TaskName). No task was changed."
    }
    if ($Task.Principal.UserId -ne $Principal.UserId -or $Task.Principal.LogonType -ne $Principal.LogonType -or
        $Task.Principal.RunLevel -ne $Principal.RunLevel) { throw 'Collection task principals differ. No task was changed.' }
}
if ($Principal.LogonType -ne 'Interactive' -or $Principal.RunLevel -ne 'Limited') { throw 'Unexpected collection principal. No task was changed.' }

# Check the real installed wrapper, since the older repair script assumes a
# direct wsl.exe action and host.json is absent on this installation.
$LauncherText = Get-Content -LiteralPath $CollectorLauncher -Raw
$ExpectedCall = '-d Ubuntu-24.04 -u michael --exec bash /home/michael/alphaflow-observation-collector/collector/run-host.sh --scheduled'
if (-not $LauncherText.Contains($ExpectedCall)) { throw 'The existing collector launcher targets an unexpected host. No task was changed.' }
if (Get-ScheduledTask -TaskName $AuditTaskName -TaskPath '\' -ErrorAction SilentlyContinue) { throw 'The audit task already exists. It was not overwritten.' }

& $WslExe -d $Distro -u $LinuxUser --exec test -r "$CollectorRoot/collector/host-audit.sh"
if ($LASTEXITCODE -ne 0) { throw 'Install and test collector/host-audit.sh first. No task was changed.' }
& $WslExe -d $Distro -u $LinuxUser --exec bash -n "$CollectorRoot/collector/host-audit.sh"
if ($LASTEXITCODE -ne 0) { throw 'Host audit shell syntax failed. No task was changed.' }
$ResolvedRoot = ((& $WslExe -d $Distro -u $LinuxUser --exec realpath -e $CollectorRoot) -join '').Trim()
if ($LASTEXITCODE -ne 0 -or $ResolvedRoot -ne $CollectorRoot) { throw 'Unexpected observation root. No task was changed.' }

$Plan = [ordered]@{
    taskName = $AuditTaskName
    triggers = @('00:05', '08:05')
    timezone = 'Taipei Standard Time'
    principal = @{ userId = $Principal.UserId; logonType = [string]$Principal.LogonType; runLevel = [string]$Principal.RunLevel }
    host = @{ distro = $Distro; user = $LinuxUser; root = $CollectorRoot; script = 'collector/host-audit.sh' }
    collectionTasksUnchanged = $CollectionNames
    noAi = $true
    activated = $false
}
if (-not $Activate) { $Plan | ConvertTo-Json -Depth 5; Write-Host 'Preflight only. Run with -Activate after the host audit acceptance test passes.'; return }

# Preserve each original task definition, then verify that registration of the
# new task did not modify either definition. Do not save passwords or keys.
New-Item -ItemType Directory -Path $SetupDir -Force | Out-Null
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupDir = Join-Path $SetupDir "audit-install-$Stamp"
New-Item -ItemType Directory -Path $BackupDir | Out-Null
$Before = @{}
foreach ($TaskName in $CollectionNames) {
    $Before[$TaskName] = Export-ScheduledTask -TaskName $TaskName -TaskPath '\'
    $Before[$TaskName] | Set-Content -LiteralPath (Join-Path $BackupDir ($TaskName.Replace(' ', '-') + '.xml')) -Encoding Unicode
}

$AuditLauncherText = @'
$ErrorActionPreference = 'Continue'
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $OutputEncoding
$AuditLogDir = Join-Path $PSScriptRoot 'audit-logs'
New-Item -ItemType Directory -Path $AuditLogDir -Force | Out-Null
$AuditLog = Join-Path $AuditLogDir ("audit-{0}-{1}.log" -f (Get-Date -Format 'yyyyMMddTHHmmss'), $PID)
Set-Location $env:USERPROFILE
"START=$(Get-Date -Format o)" | Set-Content -LiteralPath $AuditLog
$AuditExitCode = 1
try {
    & "$env:WINDIR\System32\wsl.exe" -d Ubuntu-24.04 -u michael --cd /home/michael/alphaflow-observation-collector --exec bash /home/michael/alphaflow-observation-collector/collector/host-audit.sh --scheduled >> $AuditLog 2>&1
    $AuditExitCode = $LASTEXITCODE
} catch {
    $_ | Out-String | Add-Content -LiteralPath $AuditLog
}
# The HTML is written atomically by the host auditor. Read it only after the
# host invocation returns; an unavailable report must not replace the last one.
try {
    $AuditHtml = & "$env:WINDIR\System32\wsl.exe" -d Ubuntu-24.04 -u michael --exec cat /home/michael/alphaflow-observation-collector/state/host-audit/latest.html 2>> $AuditLog
    $AuditCopyCode = $LASTEXITCODE
    if ($AuditCopyCode -ne 0 -or -not $AuditHtml) { throw 'Host audit HTML is unavailable; the previous Windows report was retained.' }
    $AuditStatusPath = Join-Path $PSScriptRoot 'audit-status.html'
    $AuditStatusTemp = $AuditStatusPath + '.tmp'
    [System.IO.File]::WriteAllText($AuditStatusTemp, (($AuditHtml -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $AuditStatusTemp -Destination $AuditStatusPath -Force
    "ALPHAFLOW_AUDIT_STATUS_COPY=completed" | Add-Content -LiteralPath $AuditLog
} catch {
    $_ | Out-String | Add-Content -LiteralPath $AuditLog
    if ($AuditExitCode -eq 0) { $AuditExitCode = 74 }
}
"ALPHAFLOW_AUDIT_EXIT=$AuditExitCode" | Add-Content -LiteralPath $AuditLog
exit $AuditExitCode
'@
$AuditLauncherText | Set-Content -LiteralPath $AuditLauncher -Encoding UTF8
$Action = New-ScheduledTaskAction -Execute $PowerShellExe -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$AuditLauncher`"" -WorkingDirectory $SetupDir
$Triggers = @(New-ScheduledTaskTrigger -Daily -At '00:05'; New-ScheduledTaskTrigger -Daily -At '08:05')
$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 45) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
# No Task Scheduler retry loop: the host audit keeps bounded recovery and the
# actual execution time, while its own lock protects overlapping audit starts.
Register-ScheduledTask -TaskName $AuditTaskName -TaskPath '\' -Action $Action -Trigger $Triggers -Settings $Settings -Principal $Principal -Description 'AlphaFlow host-only deadline audit and bounded recovery at 00:05 and 08:05 Taipei; no AI model. Existing collection schedules are preserved.' | Out-Null
foreach ($TaskName in $CollectionNames) {
    if ((Export-ScheduledTask -TaskName $TaskName -TaskPath '\') -ne $Before[$TaskName]) { throw "Original task definition unexpectedly changed: $TaskName. Review saved evidence at $BackupDir." }
}
$Plan.activated = $true
$Plan['backupDirectory'] = $BackupDir
$Plan | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $BackupDir 'installation.json') -Encoding UTF8
$Plan | ConvertTo-Json -Depth 5
Get-ScheduledTaskInfo -TaskName $AuditTaskName -TaskPath '\' | Select-Object LastRunTime, LastTaskResult, NextRunTime
Write-Host 'The original interactive principal is retained. Windows must remain signed in; a locked screen is supported.'
if ($StartTest) {
    Start-ScheduledTask -TaskName $AuditTaskName -TaskPath '\'
    Write-Host 'Audit task start requested. Inspect its completed host receipt and exit result before declaring acceptance or disabling the conversation schedule.'
}
