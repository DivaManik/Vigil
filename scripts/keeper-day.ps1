# Runs the keeper for the continuous run and keeps Windows awake exactly as long as it runs.
#
#   powershell -File scripts/keeper-day.ps1 [-Seconds 87300] [-Heartbeat 3600] [-KnownVaults 0x..]
#
# Keeping awake is a request of this process: it ends when the process does, and changes no power setting.
# It stops idle sleep only. Closing the lid, choosing Sleep, a shutdown or an empty battery still stop it.
param(
  [int]$Seconds = 87300,
  [int]$Heartbeat = 3600,
  [string]$KnownVaults = ''
)

Add-Type -Namespace Vigil -Name Power -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
# ES_CONTINUOUS | ES_SYSTEM_REQUIRED
if ([Vigil.Power]::SetThreadExecutionState([uint32]'0x80000001') -eq 0) { throw 'Windows refused to stay awake.' }

$root = Split-Path $PSScriptRoot -Parent
$env:HEARTBEAT_SECONDS = "$Heartbeat"
$env:KNOWN_VAULTS = $KnownVaults
$out = Join-Path $root 'keeper\keeper-run.out'
cmd /c "node `"$root\scripts\keeper-timed.mjs`" $Seconds >> `"$out`" 2>&1"
"keeper process ended with code $LASTEXITCODE at $((Get-Date).ToUniversalTime().ToString('o'))" | Add-Content -Encoding utf8 $out
