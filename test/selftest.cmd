@echo off
rem Self-test with fake claude/gemini/auth-bot in a scratch PACX folder: no tokens, no PACX files touched.
setlocal
set "T=%TEMP%\pacx-bot-selftest"
if exist "%T%" rmdir /s /q "%T%"
mkdir "%T%\outputs\reports\_workspace"
echo FREE ^| Claude ^| 2026-11-06 19:02 ^| - > "%T%\outputs\reports\_workspace\LOCK"
set "PACX_BOT_ROOT=%T%"
rem runtime state of the test goes to a temp folder: the real state/ gates/ logs/ of the bot are never touched
set "PACX_BOT_HOME=%TEMP%pacx-bot-selftest-home"
set "PACX_BOT_AUTHBOT=%~dp0fake-authbot"
set "PACX_BOT_CLAUDE=%~dp0fake-claude.cmd"
set "PACX_BOT_GEMINI=%~dp0fake-gemini.cmd"
cd /d "%~dp0.."
call npm run build || exit /b 1
if exist "%PACX_BOT_HOME%" rmdir /s /q "%PACX_BOT_HOME%"
echo === 1. hybrid, T1 case review fails once then passes after the fix round; both stop at Gate 2 ===
set FAKE_REVIEW_FAIL_ONCE=1
node dist\bot.js run T1 T2 --profile hybrid
set FAKE_REVIEW_FAIL_ONCE=
echo === 2. Gate 2 approved: execute, results review + auth smoke, bugs, audit, state ===
node dist\bot.js approve T1 gate2
node dist\bot.js run T1 --profile hybrid
echo === 3. auto: scan finds T1 Ready for Retest and T2 unfinished ===
node dist\bot.js auto --profile hybrid
echo === 4. gap cases approved: run only them ===
node dist\bot.js approve T1 gap
node dist\bot.js run T1 --profile hybrid
node dist\bot.js status
echo === 5. gemini failing falls back to claude ===
if exist "%PACX_BOT_HOME%" rmdir /s /q "%PACX_BOT_HOME%"
set "PACX_BOT_GEMINI=%~dp0fake-gemini-fail.cmd"
node dist\bot.js run T3 --profile gemini-max
node dist\bot.js status
echo === 6. no VPN: preflight BLOCKED stops before the execute job ===
if exist "%PACX_BOT_HOME%" rmdir /s /q "%PACX_BOT_HOME%"
set "PACX_BOT_GEMINI=%~dp0fake-gemini.cmd"
node dist\bot.js run T4
node dist\bot.js approve T4 gate2
set FAKE_AUTH_BLOCKED=1
node dist\bot.js run T4
set FAKE_AUTH_BLOCKED=
node dist\bot.js status
echo === 6b. smoke gate: staging answers but sign-in FAILs, task BLOCKED, no execute job ===
if exist "%PACX_BOT_HOME%" rmdir /s /q "%PACX_BOT_HOME%"
node dist\bot.js run T6
node dist\bot.js approve T6 gate2
set FAKE_AUTH_LOGIN_FAIL=1
node dist\bot.js run T6
set FAKE_AUTH_LOGIN_FAIL=
node dist\bot.js status
echo === 6c. API lane runs next to the Chrome lane, then publish ===
if exist "%PACX_BOT_HOME%" rmdir /s /q "%PACX_BOT_HOME%"
set FAKE_LANES=api
set FAKE_NO_FAILS=1
node dist\bot.js run T7
node dist\bot.js approve T7 gate2
node dist\bot.js run T7
set FAKE_LANES=
set FAKE_NO_FAILS=
node dist\bot.js status
echo === 7. lanes (Playwright Storefront + Chrome Admin in parallel), doc, close-out ===
if exist "%PACX_BOT_HOME%" rmdir /s /q "%PACX_BOT_HOME%"
mkdir "%T%\tools" 2>nul
copy /y "S:\JOB\PACX\PACX\tools\close-task.cmd" "%T%\tools\" >nul
copy /y "S:\JOB\PACX\PACX\tools\close-task.ps1" "%T%\tools\" >nul
set FAKE_LANES=1
set FAKE_NO_FAILS=1
node dist\bot.js run T5
node dist\bot.js doc T5 "4.3 refused before Gate 5"
node dist\bot.js approve T5 gate2
node dist\bot.js run T5
node dist\bot.js doc T5 "4.3 Domain renewal"
node dist\bot.js close T5
set FAKE_LANES=
set FAKE_NO_FAILS=
node dist\bot.js status
dir /b "%T%\_to_delete\T5" 2>nul
type "%T%\outputs\reports\T1\auth-smoke.json" 2>nul
echo.
dir /b "%T%\outputs\reports\T1"
if exist "%PACX_BOT_HOME%" rmdir /s /q "%PACX_BOT_HOME%"
