# Install the setup file as a person does (no administrator), use the app twice at $0, update it, and uninstall it.
# Usage: pwsh scripts/windows/smoke-app.ps1 <setup.exe> <folder for the reports>
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Reports)
$ErrorActionPreference = 'Stop'
$app = Join-Path $env:LOCALAPPDATA 'Programs\Vinci Studio'
$data = Join-Path ([IO.Path]::GetTempPath()) "vinci smoke $PID"   # a space, as in many user names
New-Item -ItemType Directory -Force $Reports, $data | Out-Null
$Reports = (Resolve-Path $Reports).Path
function Stop-Smoke([string]$why) {
  Get-ChildItem (Join-Path $data 'app\Logs') -ErrorAction SilentlyContinue |
    ForEach-Object { "--- $($_.Name)"; Get-Content $_ -Tail 60 } | Out-Host
  throw "smoke-app: $why"
}
function Leftover { Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($app, 'OrdinalIgnoreCase') } }
# Waits until the check is true, for 10 seconds at most.
function Wait-Until([scriptblock]$check) {
  $end = (Get-Date).AddSeconds(10)
  while (-not (& $check)) {
    if ((Get-Date) -gt $end) { return $false }
    Start-Sleep -Milliseconds 100
  }
  return $true
}

$install = Start-Process $Setup '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "smoke-app: setup ended with $($install.ExitCode)" }
if (-not (Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Vinci Studio.lnk")) { throw 'smoke-app: no Start menu entry' }
Write-Host 'smoke-app: installed'

# The second start must find the runs of the first one.
foreach ($start in 1, 2) {
  $report = Join-Path $Reports "smoke-$start.json"
  $run = Start-Process "$app\Vinci Studio.exe" "--smoke-report `"$report`" --smoke-home `"$data`"" -PassThru
  if (-not $run.WaitForExit(240000)) { $run.Kill(); Stop-Smoke "start $start did not end in 4 minutes" }
  if (-not (Test-Path $report)) { Stop-Smoke "start $start wrote no report (code $($run.ExitCode))" }
  Get-Content $report | Out-Host
  $result = Get-Content $report -Raw | ConvertFrom-Json
  if (-not $result.ok) { Stop-Smoke "start $start failed" }
  if (($start -eq 1) -ne ($result.runs_before -eq 0)) { Stop-Smoke "start $start found $($result.runs_before) runs" }
  if (-not (Wait-Until { -not (Leftover) })) { Leftover | Out-Host; Stop-Smoke 'programs still run after the window closed' }
}
# The installed app updates itself with this setup file, which a local server offers as a newer version.
python (Join-Path $PSScriptRoot '..\smoke-update.py') $app $Setup | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'smoke-app: the update failed' }
if (-not (Wait-Until { -not (Leftover) })) { Leftover | Out-Host; throw 'smoke-app: programs still run after the update' }
if (Select-String -Path "$data\app\Logs\*.log" -Pattern 'Bearer [0-9a-f]{20}|VINCI_BRIDGE_TOKEN' -Quiet) { throw 'smoke-app: a token is in the logs' }

# The updated app used the folder of a normal start. The person's Library is in the web view's store there, and an
# uninstall must not touch it (COREPRODUC-997). The web view needs a moment to close its files.
$local = Join-Path $env:LOCALAPPDATA 'Vinci'
function WebView { Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" | Where-Object CommandLine -like "*$local*" }
function Library { "$((Get-ChildItem "$local\WebView2\EBWebView\Default\Local Storage\leveldb" -ErrorAction SilentlyContinue | Get-FileHash).Hash)" }
if (-not (Wait-Until { -not (WebView) })) { throw 'smoke-app: the web view still runs' }
$library = Library
if (-not $library) { throw 'smoke-app: the web view has no store' }
Start-Process "$app\unins000.exe" '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait
if (-not (Wait-Until { -not (Test-Path $app) })) { Get-ChildItem -Recurse $app | Out-Host; throw 'smoke-app: the uninstall left the app' }
if ((Library) -ne $library) { throw 'smoke-app: the uninstall deleted the Library' }
if ((Test-Path "$local\Logs") -or (Test-Path "$local\WebView2\EBWebView\Default\Cache")) { throw 'smoke-app: the uninstall left the logs or the cache' }
Remove-Item -Recurse -Force $data
Write-Host 'smoke-app ok: installed, used twice at $0, updated, and uninstalled with the Library kept'
