# Live dashboard check with fake CLIs: two tasks run slow jobs while the dashboard is queried.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$T = Join-Path $env:TEMP 'pacx-bot-dashtest'
if (Test-Path $T) { Remove-Item -Recurse -Force $T }
New-Item -ItemType Directory -Force "$T\outputs\reports\_workspace" | Out-Null
Set-Content "$T\outputs\reports\_workspace\LOCK" 'FREE | Claude | 2026-11-06 19:02 | -'
$env:PACX_BOT_ROOT = $T; $env:PACX_BOT_AUTHBOT = "$PSScriptRoot\fake-authbot"
$env:PACX_BOT_CLAUDE = "$PSScriptRoot\fake-claude.cmd"; $env:PACX_BOT_GEMINI = "$PSScriptRoot\fake-gemini.cmd"; $env:FAKE_SLOW = '9000'
Set-Location $root
foreach ($d in 'state', 'gates', 'logs', '.generated') { if (Test-Path $d) { Remove-Item -Recurse -Force $d } }
$dash = Start-Process node -ArgumentList 'bot.mjs', 'dashboard', '--no-open', '--port', '3911' -PassThru -WindowStyle Hidden
$run = Start-Process node -ArgumentList 'bot.mjs', 'run', 'D1', 'D2', '--profile', 'hybrid' -PassThru -WindowStyle Hidden
Start-Sleep 14
$s = Invoke-RestMethod 'http://127.0.0.1:3911/api/state'
"page: " + (Invoke-WebRequest 'http://127.0.0.1:3911/' -UseBasicParsing).StatusCode
"evil Host header: " + $(try { (Invoke-WebRequest 'http://127.0.0.1:3911/api/state' -Headers @{ Host = 'evil.example:3911' } -UseBasicParsing).StatusCode } catch { $_.Exception.Response.StatusCode.value__ })
"--- sub agents running/queued: $($s.running.Count)"
$s.running | ForEach-Object { "#{0,-3} {1,-8} {2,-48} ai={3,-14} slot={4,-22} pid={5} {6}s alive={7}" -f $_.task, $_.status, $_.label, $_.ai, $_.slot, $_.pid, $_.elapsedSec, $_.alive }
"--- slots"; $s.slots | ForEach-Object { "{0,-12} busy={1} {2}" -f $_.name, $_.busy, $_.by }
"--- tasks"; $s.tasks | ForEach-Object { "#{0} {1} {2}/{3} running={4}" -f $_.id, $_.stage, $_.done, $_.total, $_.running }
Stop-Process $run.Id -Force -ErrorAction SilentlyContinue; Get-CimInstance Win32_Process -Filter "ParentProcessId=$($run.Id)" | ForEach-Object { Stop-Process $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep 2
$s2 = Invoke-RestMethod 'http://127.0.0.1:3911/api/state'
"--- after killing the bot process: dead sub agents detected = " + @($s2.running | Where-Object { $_.alive -eq $false }).Count + " of " + $s2.running.Count
Stop-Process $dash.Id -Force
foreach ($d in 'state', 'gates', 'logs', '.generated') { if (Test-Path $d) { Remove-Item -Recurse -Force $d } }
