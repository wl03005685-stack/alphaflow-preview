param([switch]$Activate, [switch]$StartTest, [switch]$UpdateExisting)
$ErrorActionPreference = 'Stop'
$TaskName = 'AlphaFlow Backup Refresh'
$OriginalNames = @('AlphaFlow Observation Collector', 'AlphaFlow Morning Refresh', 'AlphaFlow Observation Audit')
# More than two hours between adjacent source checks avoids skipping a round
# because a previous invocation started a few seconds later than its timer.
$Times = @('10:45', '14:45', '17:00', '19:15', '21:20')
$PreviousTimes = @('10:30', '14:30', '16:30', '18:30', '20:30')
$Distro = 'Ubuntu-24.04'
$LinuxUser = 'michael'
$CollectorRoot = '/home/michael/alphaflow-observation-collector'
$SetupDir = Join-Path $env:LOCALAPPDATA 'AlphaFlowObservationCollector'
$CollectorLauncher = Join-Path $SetupDir 'scheduled-launcher.ps1'
$BackupLauncher = Join-Path $SetupDir 'backup-launcher.ps1'
$PowerShellExe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$WslExe = Join-Path $env:WINDIR 'System32\wsl.exe'
$Arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$BackupLauncher`""

function Get-DefinitionHash([string]$Text) {
    $Sha = [System.Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($Sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-', '').ToLowerInvariant() }
    finally { $Sha.Dispose() }
}

if ($StartTest -and -not $Activate) { throw '-StartTest requires -Activate. No task was changed.' }
if ($UpdateExisting -and -not $Activate) { throw '-UpdateExisting requires -Activate. No task was changed.' }
if ((Get-TimeZone).Id -ne 'Taipei Standard Time') { throw 'Expected Taipei Standard Time. No timezone or task was changed.' }
if (-not (Test-Path -LiteralPath $WslExe) -or -not (Test-Path -LiteralPath $CollectorLauncher)) { throw 'Existing observation installation not found. No task was changed.' }

$OriginalTasks = @($OriginalNames | ForEach-Object { Get-ScheduledTask -TaskName $_ -TaskPath '\' })
$Principal = $OriginalTasks[0].Principal
foreach ($Task in $OriginalTasks) {
    if ($Task.Principal.UserId -ne $Principal.UserId -or $Task.Principal.LogonType -ne $Principal.LogonType -or
        $Task.Principal.RunLevel -ne $Principal.RunLevel) { throw 'Original task principals differ. No task was changed.' }
}
if ($Principal.LogonType -ne 'Interactive' -or $Principal.RunLevel -ne 'Limited') { throw 'Expected the existing Interactive Limited principal. No task was changed.' }
$CollectorText = Get-Content -LiteralPath $CollectorLauncher -Raw
if (-not $CollectorText.Contains('-d Ubuntu-24.04 -u michael --exec bash /home/michael/alphaflow-observation-collector/collector/run-host.sh --scheduled')) {
    throw 'The existing launcher targets an unexpected host. No task was changed.'
}
$BeforeXml = @{}
$BeforeHash = @{}
foreach ($Name in $OriginalNames) {
    $BeforeXml[$Name] = Export-ScheduledTask -TaskName $Name -TaskPath '\'
    $BeforeHash[$Name] = Get-DefinitionHash $BeforeXml[$Name]
}

foreach ($Relative in @('collector/run-backups.sh', 'collector/refresh-backups.mjs', 'collector/third-party-global.mjs', 'collector/third-party-00406A/collect.mjs')) {
    & $WslExe -d $Distro -u $LinuxUser --exec test -r "$CollectorRoot/$Relative"
    if ($LASTEXITCODE -ne 0) { throw "Install and test $Relative first. No task was changed." }
}
& $WslExe -d $Distro -u $LinuxUser --exec bash -n "$CollectorRoot/collector/run-backups.sh"
if ($LASTEXITCODE -ne 0) { throw 'Backup shell syntax failed. No task was changed.' }
$ResolvedRoot = ((& $WslExe -d $Distro -u $LinuxUser --exec realpath -e $CollectorRoot) -join '').Trim()
if ($LASTEXITCODE -ne 0 -or $ResolvedRoot -ne $CollectorRoot) { throw 'Unexpected observation root. No task was changed.' }

$BackupLauncherText = @'
$ErrorActionPreference = 'Continue'
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $OutputEncoding
$LogDir = Join-Path $PSScriptRoot 'backup-logs'
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$Log = Join-Path $LogDir ("backup-{0}-{1}.log" -f (Get-Date -Format 'yyyyMMddTHHmmss'), $PID)
Set-Location $env:USERPROFILE
"START=$(Get-Date -Format o)" | Set-Content -LiteralPath $Log
$BackupExit = 1
try {
    & "$env:WINDIR\System32\wsl.exe" -d Ubuntu-24.04 -u michael --cd /home/michael/alphaflow-observation-collector --exec bash /home/michael/alphaflow-observation-collector/collector/run-backups.sh --scheduled >> $Log 2>&1
    $BackupExit = $LASTEXITCODE
} catch { $_ | Out-String | Add-Content -LiteralPath $Log }
"ALPHAFLOW_BACKUP_LAUNCH_EXIT=$BackupExit" | Add-Content -LiteralPath $Log
exit $BackupExit
'@

$Existing = Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue
$NeedsTimeUpdate = $false
if ($Existing) {
    $ActualTimes = @($Existing.Triggers | ForEach-Object { ([datetime]$_.StartBoundary).ToString('HH:mm') } | Sort-Object)
    $NeedsTimeUpdate = ($ActualTimes -join ',') -ne (($Times | Sort-Object) -join ',')
    $KnownPreviousTimes = ($ActualTimes -join ',') -eq (($PreviousTimes | Sort-Object) -join ',')
    if (@($Existing.Actions).Count -ne 1 -or $Existing.Actions[0].Execute -ne $PowerShellExe -or
        $Existing.Actions[0].Arguments -ne $Arguments -or $Existing.Actions[0].WorkingDirectory -ne $SetupDir -or
        $Existing.Principal.UserId -ne $Principal.UserId -or $Existing.Principal.LogonType -ne 'Interactive' -or
        $Existing.Principal.RunLevel -ne 'Limited' -or ($NeedsTimeUpdate -and -not ($UpdateExisting -and $KnownPreviousTimes))) {
        throw 'A different backup task already exists. It was not overwritten.'
    }
    if (-not (Test-Path -LiteralPath $BackupLauncher) -or (Get-Content -LiteralPath $BackupLauncher -Raw).TrimEnd() -ne $BackupLauncherText.TrimEnd()) {
        throw 'The existing backup launcher differs. It was not overwritten.'
    }
}

$Plan = [ordered]@{
    taskName = $TaskName; triggers = $Times; timezone = 'Taipei Standard Time'
    principal = @{ userId = $Principal.UserId; logonType = 'Interactive'; runLevel = 'Limited' }
    host = @{ distro = $Distro; user = $LinuxUser; root = $CollectorRoot; script = 'collector/run-backups.sh' }
    originalTasksUnchanged = $OriginalNames; originalTaskDefinitionSha256 = $BeforeHash
    noAi = $true; activated = $false; alreadyInstalled = [bool]$Existing; triggerUpdate = $NeedsTimeUpdate
}
if (-not $Activate) {
    $Plan | ConvertTo-Json -Depth 6
    Write-Host 'Preflight only. No launcher, task, or external file was written.'
    return
}

if (-not $Existing) {
    New-Item -ItemType Directory -Path $SetupDir -Force | Out-Null
    $BackupDir = Join-Path $SetupDir ("backup-install-{0}-{1}" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $PID)
    New-Item -ItemType Directory -Path $BackupDir | Out-Null
    $SavedHashes = @{}
    foreach ($Name in $OriginalNames) {
        $File = Join-Path $BackupDir ($Name.Replace(' ', '-') + '.xml')
        $BeforeXml[$Name] | Set-Content -LiteralPath $File -Encoding Unicode
        $SavedHashes[$Name] = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    $BackupLauncherText | Set-Content -LiteralPath $BackupLauncher -Encoding UTF8
    $Action = New-ScheduledTaskAction -Execute $PowerShellExe -Argument $Arguments -WorkingDirectory $SetupDir
    $Triggers = @($Times | ForEach-Object { New-ScheduledTaskTrigger -Daily -At $_ })
    $Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 45) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $Action -Trigger $Triggers -Settings $Settings -Principal $Principal -Description 'AlphaFlow daytime fixed-program backup refresh and verified publication; preserves original collection and audit tasks. No AI.' | Out-Null
    $Plan['backupDirectory'] = $BackupDir
    $Plan['savedOriginalXmlSha256'] = $SavedHashes
}

if ($Existing -and $NeedsTimeUpdate) {
    $BackupDir = Join-Path $SetupDir ("backup-times-update-{0}-{1}" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $PID)
    New-Item -ItemType Directory -Path $BackupDir | Out-Null
    Export-ScheduledTask -TaskName $TaskName -TaskPath '\' | Set-Content -LiteralPath (Join-Path $BackupDir 'previous-backup-task.xml') -Encoding Unicode
    foreach ($Name in $OriginalNames) {
        $BeforeXml[$Name] | Set-Content -LiteralPath (Join-Path $BackupDir ($Name.Replace(' ', '-') + '.xml')) -Encoding Unicode
    }
    $Triggers = @($Times | ForEach-Object { New-ScheduledTaskTrigger -Daily -At $_ })
    Set-ScheduledTask -TaskName $TaskName -TaskPath '\' -Trigger $Triggers | Out-Null
    $Plan['backupDirectory'] = $BackupDir
}

foreach ($Name in $OriginalNames) {
    $AfterHash = Get-DefinitionHash (Export-ScheduledTask -TaskName $Name -TaskPath '\')
    if ($AfterHash -ne $BeforeHash[$Name]) { throw "Original task definition changed: $Name. Review the preserved XML before proceeding." }
}
$Plan.activated = $true
if ($Plan.Contains('backupDirectory')) {
    $Plan | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $Plan.backupDirectory 'installation.json') -Encoding UTF8
}
$Plan | ConvertTo-Json -Depth 6
Get-ScheduledTaskInfo -TaskName $TaskName -TaskPath '\' | Select-Object LastRunTime, LastTaskResult, NextRunTime
Write-Host 'Interactive account must remain signed in; a locked screen is supported. Registration does not prove collection or publication success.'
if ($StartTest) {
    Start-ScheduledTask -TaskName $TaskName -TaskPath '\'
    Write-Host 'One backup test start requested. Verify its immutable host receipt, formal publication and friend synchronization separately.'
}
