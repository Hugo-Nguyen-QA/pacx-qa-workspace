# Live dashboard check with fake CLIs: two tasks run slow jobs while the dashboard is queried.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$T = Join-Path $env:TEMP 'pacx-bot-dashtest'
if (Test-Path $T) { Remove-Item -Recurse -Force $T }
New-Item -ItemType Directory -Force "$T\outputs\reports\_workspace" | Out-Null
Set-Content "$T\outputs\reports\_workspace\LOCK" 'FREE | Claude | 2026-11-06 19:02 | -'
$H = Join-Path $env:TEMP 'pacx-bot-dashtest-home'; if (Test-Path $H) { Remove-Item -Recurse -Force $H }
$env:PACX_BOT_HOME = $H  # runtime state in a temp folder: the bot's real state is never touched
$env:PACX_BOT_ROOT = $T; $env:PACX_BOT_AUTHBOT = "$PSScriptRoot\fake-authbot"
$env:PACX_BOT_CLAUDE = "$PSScriptRoot\fake-claude.cmd"; $env:PACX_BOT_GEMINI = "$PSScriptRoot\fake-gemini.cmd"; $env:FAKE_SLOW = '9000'
Set-Location $root
$dash = Start-Process node -ArgumentList 'bot.mjs', 'dashboard', '--no-open', '--port', '3911' -PassThru -WindowStyle Hidden
$run = Start-Process node -ArgumentList 'bot.mjs', 'run', 'D1', 'D2', '--profile', 'hybrid' -PassThru -WindowStyle Hidden
Start-Sleep 14
$s = Invoke-RestMethod 'http://127.0.0.1:3911/api/state'
"page: " + (Invoke-WebRequest 'http://127.0.0.1:3911/' -UseBasicParsing).StatusCode
"evil Host header: " + $(try { (Invoke-WebRequest 'http://127.0.0.1:3911/api/state' -Headers @{ Host = 'evil.example:3911' } -UseBasicParsing).StatusCode } catch { $_.Exception.Response.StatusCode.value__ })
"--- sub agents running/queued: $($s.running.Count)"
$s.running | ForEach-Object { "#{0,-3} {1,-8} {2,-48} ai={3,-14} slot={4,-22} pid={5} {6}s alive={7}" -f $_.task, $_.status, $_.label, $_.ai, $_.slot, $_.pid, $_.elapsedSec, $_.alive }
"--- slots"; $s.slots | ForEach-Object { "{0,-12} busy={1} {2}" -f $_.name, $_.busy, $_.by }
"--- tasks"; $s.tasks | ForEach-Object { "#{0} {1} {2}/{3} running={4} progress={5}% at={6}" -f $_.id, $_.stage, $_.done, $_.total, $_.running, $_.progress.percent, $_.progress.currentName }
"--- live activity"; $s.agents | Where-Object { $_.activity } | ForEach-Object { "#{0} {1,-18} now: {2}" -f $_.task, $_.key, $_.activity.now }
"static: " + (Invoke-WebRequest 'http://127.0.0.1:3911/office.js' -UseBasicParsing).StatusCode + " " + (Invoke-WebRequest 'http://127.0.0.1:3911/office.css' -UseBasicParsing).StatusCode
"action without header: " + $(try { (Invoke-WebRequest 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Body '{"action":"stop","id":"D1"}' -UseBasicParsing).StatusCode } catch { $_.Exception.Response.StatusCode.value__ })
"action cross-origin: " + $(try { (Invoke-WebRequest 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Headers @{ 'x-pacx-dash' = '1'; Origin = 'https://evil.example' } -Body '{"action":"stop","id":"D1"}' -UseBasicParsing).StatusCode } catch { $_.Exception.Response.StatusCode.value__ })
"action bad id: " + $(try { (Invoke-WebRequest 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Headers @{ 'x-pacx-dash' = '1' } -Body '{"action":"stop","id":"../x"}' -UseBasicParsing).StatusCode } catch { $_.Exception.Response.StatusCode.value__ })
"action stop D2: " + (Invoke-RestMethod 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Headers @{ 'x-pacx-dash' = '1' } -Body '{"action":"stop","id":"D2"}').ok
"action set-ai profile: " + (Invoke-RestMethod 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Headers @{ 'x-pacx-dash' = '1' } -Body '{"action":"set-ai","profile":"hybrid"}').ok
"action set-ai kind: " + (Invoke-RestMethod 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Headers @{ 'x-pacx-dash' = '1' } -Body '{"action":"set-ai","kind":"plan","spec":"gemini:pro"}').ok
"action set-ai reset: " + (Invoke-RestMethod 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Headers @{ 'x-pacx-dash' = '1' } -Body '{"action":"set-ai","kind":"reset","spec":"reset"}').ok
"action set-ai restore claude: " + (Invoke-RestMethod 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Headers @{ 'x-pacx-dash' = '1' } -Body '{"action":"set-ai","profile":"claude","clearAssign":true}').ok
Stop-Process $run.Id -Force -ErrorAction SilentlyContinue; Get-CimInstance Win32_Process -Filter "ParentProcessId=$($run.Id)" | ForEach-Object { Stop-Process $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep 2
$s2 = Invoke-RestMethod 'http://127.0.0.1:3911/api/state'
"--- after killing the bot process: dead sub agents detected = " + @($s2.running | Where-Object { $_.alive -eq $false }).Count + " of " + $s2.running.Count
"action abort D1: " + (Invoke-RestMethod 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Headers @{ 'x-pacx-dash' = '1' } -Body '{"action":"abort","id":"D1"}').ok
$s3 = Invoke-RestMethod 'http://127.0.0.1:3911/api/state'
$d1Task = $s3.tasks | Where-Object { $_.id -eq 'D1' }
"--- after abort D1: stage=$($d1Task.stage), active subagents in 3D=" + @($s3.agentRegistry.activeAgents | Where-Object { $_.currentTask -eq 'D1' -and $_.type -eq 'SUBAGENT' }).Count
"action delete D1: " + (Invoke-RestMethod 'http://127.0.0.1:3911/api/action' -Method Post -ContentType 'application/json' -Headers @{ 'x-pacx-dash' = '1' } -Body '{"action":"delete","id":"D1"}').ok
$s4 = Invoke-RestMethod 'http://127.0.0.1:3911/api/state'
"--- after delete D1: state file exists=" + (Test-Path "$H\state\D1.json") + ", remaining tasks=" + ($s4.tasks.id -join ',')
Stop-Process $dash.Id -Force
