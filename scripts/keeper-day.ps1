# Runs the keeper for the continuous run and keeps Windows awake exactly as long as it runs.
#
#   powershell -File scripts/keeper-day.ps1 [-Seconds 87300] [-Heartbeat 3600] [-KnownVaults 0x..] [-Detach]
#
# -Detach starts the run through a one-off Windows scheduled task, which removes itself at the end. A process
# started from a terminal or an agent can be stopped together with it; this one is a child of the Task
# Scheduler.
#
# Keeping awake is a request of this process: it ends when the process does, and changes no power setting.
# It stops idle sleep only. Closing the lid, choosing Sleep, a shutdown or an empty battery still stop it.
param(
  [int]$Seconds = 87300,
  [int]$Heartbeat = 3600,
  [string]$KnownVaults = '',
  [switch]$Detach,
  # Set by -Detach: the scheduled task to remove when the run is over.
  [string]$TaskName = ''
)

if ($Detach) {
  $name = 'VigilKeeperRun'
  $arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" -Seconds $Seconds -Heartbeat $Heartbeat -TaskName $name"
  if ($KnownVaults) { $arguments += " -KnownVaults $KnownVaults" }
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory (Split-Path $PSScriptRoot -Parent)
  # Without these Windows would not start the task on battery, or would stop it when unplugged.
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds ($Seconds + 3600))
  Register-ScheduledTask -TaskName $name -Action $action -Settings $settings -ErrorAction Stop | Out-Null
  Start-ScheduledTask -TaskName $name -ErrorAction Stop
  "started the scheduled task $name; output goes to keeper\keeper-run.out"
  return
}

Add-Type -Namespace Vigil -Name Power -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
# ES_CONTINUOUS | ES_SYSTEM_REQUIRED
if ([Vigil.Power]::SetThreadExecutionState([uint32]'0x80000001') -eq 0) { throw 'Windows refused to stay awake.' }

$root = Split-Path $PSScriptRoot -Parent
$env:HEARTBEAT_SECONDS = "$Heartbeat"
$env:KNOWN_VAULTS = $KnownVaults
$out = Join-Path $root 'keeper\keeper-run.out'
cmd /c "node `"$root\scripts\keeper-timed.mjs`" $Seconds >> `"$out`" 2>&1"
"keeper process ended with code $LASTEXITCODE at $((Get-Date).ToUniversalTime().ToString('o'))" | Add-Content -Encoding utf8 $out
if ($TaskName) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
