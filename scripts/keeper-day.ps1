# Runs the keeper for the continuous run, brings it back if it dies, and keeps Windows awake while it runs.
#
#   powershell -File scripts/keeper-day.ps1 -Detach [-Seconds 87300] [-Heartbeat 3600] [-KnownVaults 0x..]
#
# -Detach registers a scheduled task that runs under `conhost.exe --headless`: its console has no window, so
# there is nothing to close and no Ctrl+C typed on the desktop reaches it. (A task with no desktop session at
# all, S4U, needs an administrator.) Node is restarted 30 s after it dies; if this script dies
# too, the task's trigger starts it again within 5 minutes. Both go into the same log under one run id. The
# task removes itself when the run is over.
#
# Keeping awake is a request of this process: it ends when the process does, and changes no power setting.
# It stops idle sleep only. Closing the lid, choosing Sleep, a shutdown or an empty battery still stop it.
param(
  [int]$Seconds = 87300,
  [int]$Heartbeat = 3600,
  [string]$KnownVaults = '',
  [switch]$Detach,
  [string]$TaskName = 'VigilKeeperRun',
  # Log, status, state and output files go here, relative to the repository root.
  [string]$Dir = 'keeper',
  # For a trial that must find no vaults: the block events are read from.
  [string]$FromBlock = '',
  # Set by -Detach: when the run ends, as a UTC time. It is also the run's id.
  [string]$Until = ''
)

$root = Split-Path $PSScriptRoot -Parent

if ($Detach) {
  $end = (Get-Date).ToUniversalTime().AddSeconds($Seconds).ToString('yyyy-MM-ddTHH:mm:ssZ')
  $arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Heartbeat $Heartbeat -TaskName $TaskName -Dir $Dir -Until $end"
  if ($KnownVaults) { $arguments += " -KnownVaults $KnownVaults" }
  if ($FromBlock) { $arguments += " -FromBlock $FromBlock" }
  $action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe $arguments" -WorkingDirectory $root
  # Starts it again if it is not running; while it runs the new start is ignored.
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Seconds ($Seconds + 3600))
  # Without the battery settings Windows would not start the task on battery, or would stop it when unplugged.
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds ($Seconds + 3600))
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -ErrorAction Stop | Out-Null
  Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
  "started the scheduled task $TaskName until $end; output goes to $Dir\keeper-run.out"
  return
}

$folder = Join-Path $root $Dir
New-Item -ItemType Directory -Force $folder | Out-Null
$out = Join-Path $folder 'keeper-run.out'
function Write-Line([string]$text) {
  "$((Get-Date).ToUniversalTime().ToString('o')) $text" | Add-Content -Encoding utf8 $out
}

$end = if ($Until) { [datetime]::Parse($Until).ToUniversalTime() } else { (Get-Date).ToUniversalTime().AddSeconds($Seconds) }

Add-Type -Namespace Vigil -Name Power -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
# ES_CONTINUOUS | ES_SYSTEM_REQUIRED
if ([Vigil.Power]::SetThreadExecutionState([uint32]'0x80000001') -eq 0) { throw 'Windows refused to stay awake.' }

$env:RUN_ID = $end.ToString('o')
$env:WRAPPER_PID = "$PID"
$env:HEARTBEAT_SECONDS = "$Heartbeat"
$env:KNOWN_VAULTS = $KnownVaults
$env:LOG_FILE = Join-Path $folder 'keeper-log.jsonl'
$env:STATUS_FILE = Join-Path $folder 'status.json'
$env:STATE_FILE = Join-Path $folder 'keeper-state.json'
if ($FromBlock) { $env:FROM_BLOCK = $FromBlock }

# A keeper left behind by a wrapper that died would share the wallet with the new one. The log path on its
# command line tells the keepers of one folder from those of another.
$mark = "keeper-timed.mjs`" `"$Dir`""
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($mark) } |
  ForEach-Object { Write-Line "stopping the keeper left behind, pid $($_.ProcessId)"; Stop-Process -Id $_.ProcessId -Force }

while ($true) {
  $left = [int][Math]::Floor(($end - (Get-Date).ToUniversalTime()).TotalSeconds)
  if ($left -le 0) { break }
  Write-Line "wrapper $PID starts the keeper for $left s"
  cmd /c "node `"$root\scripts\keeper-timed.mjs`" `"$Dir`" $left >> `"$out`" 2>&1"
  Write-Line "keeper process ended with code $LASTEXITCODE"
  if (($end - (Get-Date).ToUniversalTime()).TotalSeconds -gt 60) { Start-Sleep 30 } else { break }
}
Write-Line 'the run is over'
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
