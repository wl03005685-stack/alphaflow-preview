param([switch]$Activate,[string]$Distro)
$ErrorActionPreference = 'Stop'
$Site = 'https://alphaflow-observation-lab.wl03005685.chatgpt.site'
$SetupDir = Join-Path $env:LOCALAPPDATA 'AlphaFlowObservationCollector'
$ConfigFile = Join-Path $SetupDir 'host.json'
$TaskName = 'AlphaFlow Observation Collector'
if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { throw 'WSL is required. This installer does not modify the old AlphaFlow app.' }
if (-not $Distro) { $Distro = ((& wsl.exe --exec printenv WSL_DISTRO_NAME) -join '').Trim() }
if ($LASTEXITCODE -ne 0 -or $Distro -notmatch '^[A-Za-z0-9 ._-]+$') { throw 'Cannot determine the WSL distribution. Use -Distro with its installed name.' }
if ($Activate) {
    if (-not (Test-Path $ConfigFile)) { throw 'Run preparation first.' }
    $Config = Get-Content $ConfigFile -Raw | ConvertFrom-Json
    $Distro = $Config.distro
    $LinuxUser = $Config.user
    $Root = $Config.root
    if ($Distro -notmatch '^[A-Za-z0-9 ._-]+$' -or $LinuxUser -notmatch '^[a-z_][a-z0-9_-]*$' -or $Root -notmatch '^/[A-Za-z0-9/_.-]+$') { throw 'Invalid installation configuration.' }
    if ((Get-TimeZone).Id -ne 'Taipei Standard Time') { throw 'Windows must use Taipei Standard Time for the 21:30 task. No timezone setting was changed.' }
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { throw 'The new collector task already exists. It was not overwritten.' }
    Write-Host 'Running one full collection and verified website update before enabling the timer...'
    & wsl.exe -d $Distro -u $LinuxUser --exec bash "$Root/collector/run-host.sh" --manual
    if ($LASTEXITCODE -notin @(0,1)) { throw 'The supervised run did not pass. No scheduled task was created. Keep the output for diagnosis.' }
    $WindowsUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $Action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\wsl.exe" -Argument "-d `"$Distro`" -u $LinuxUser --exec bash $Root/collector/run-host.sh --scheduled"
    $Trigger = New-ScheduledTaskTrigger -Daily -At '21:30'
    $Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    # Interactive token avoids saving a Windows password. Locked is OK; signed out
    # is not. The final output makes this limitation explicit.
    $Principal = New-ScheduledTaskPrincipal -UserId $WindowsUser -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Principal $Principal -Description 'AlphaFlow independent collection and signed data publication; no AI model.' | Out-Null
    Get-ScheduledTaskInfo -TaskName $TaskName | Select-Object NextRunTime,LastRunTime,LastTaskResult
    Write-Host 'Enabled at 21:30 Taiwan time. Keep Windows signed in (locking the screen is OK). No Windows password was stored.'
    return
}
New-Item -ItemType Directory -Path $SetupDir -Force | Out-Null
$Zip = Join-Path $SetupDir 'alphaflow-collector.zip'
Invoke-WebRequest -UseBasicParsing -Uri "$Site/alphaflow-collector.zip" -OutFile $Zip
$Payload = Join-Path $SetupDir 'payload'
Expand-Archive -LiteralPath $Zip -DestinationPath $Payload -Force
$LinuxSetup = ((& wsl.exe -d $Distro --exec wslpath -a (Join-Path $Payload 'collector\setup-linux.sh')) -join '').Trim()
$LinuxZip = ((& wsl.exe -d $Distro --exec wslpath -a $Zip) -join '').Trim()
$LinuxUser = ((& wsl.exe -d $Distro --exec id -un) -join '').Trim()
if ($LASTEXITCODE -ne 0) { throw 'Cannot access the selected WSL distribution.' }
$Output = & wsl.exe -d $Distro -u $LinuxUser --exec bash $LinuxSetup $LinuxZip
$SetupExit = $LASTEXITCODE
$Output | ForEach-Object { Write-Host $_ }
if ($SetupExit -ne 0) { throw 'Preparation stopped. No schedule was enabled. Return the final error lines, without any private-key file.' }
$RootLine = $Output | Where-Object { $_ -like 'ALPHAFLOW_HOST_ROOT=*' } | Select-Object -Last 1
if (-not $RootLine) { throw 'Preparation did not return an installation path.' }
$Root = $RootLine.Substring('ALPHAFLOW_HOST_ROOT='.Length)
@{distro=$Distro;user=$LinuxUser;root=$Root} | ConvertTo-Json | Set-Content $ConfigFile -Encoding UTF8
Copy-Item -LiteralPath $PSCommandPath -Destination (Join-Path $SetupDir 'install-collector.ps1') -Force -ErrorAction SilentlyContinue
Write-Host 'Preparation complete. Send ONLY the ALPHAFLOW_PUBLIC_KEY= line to pair this host. It is a public key, not a password.'
Write-Host 'No task has been enabled yet. Keep state/private-key.json private.'
