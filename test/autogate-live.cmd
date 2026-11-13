@echo off
rem Live auto-gate (D-WS-179) with fake claude/auth-bot: a green task passes Gate 2 by itself and runs to Gate 5;
rem a red one (no smoke evidence) stays at Gate 2. No tokens, no PACX files touched.
setlocal
set "T=%TEMP%\pacx-bot-autogate"
set "A=%TEMP%\pacx-bot-autogate-authbot"
set "TB=%TEMP%\pacx-bot-autogate-trello"
for %%D in ("%T%" "%A%" "%TB%") do if exist %%D rmdir /s /q %%D
mkdir "%T%\outputs\reports\_workspace" "%A%\dist" "%A%\reports" "%A%\data" "%TB%\data"
echo FREE ^| Claude ^| 2026-11-06 19:02 ^| - > "%T%\outputs\reports\_workspace\LOCK"
copy /y "%~dp0fake-authbot\dist\cli.js" "%A%\dist\cli.js" >nul
node -e "const fs=require('fs');const now=new Date().toISOString();const c=(site,flow)=>({site,flow,status:'PASS',reason:'ok',evidence:[],steps:[],durationMs:1});fs.writeFileSync(process.argv[1],JSON.stringify({overall:'PASS',endedAt:now,counts:{pass:2},results:[c('SG','login-storefront'),c('SG','purchase')]}))" "%A%\reports\latest-matrix.json"
set "PACX_BOT_ROOT=%T%"
set "PACX_BOT_HOME=%TEMP%\pacx-bot-autogate-home"
set "PACX_BOT_AUTHBOT=%A%"
set "PACX_BOT_TRELLOBOT=%TB%"
set "PACX_BOT_CLAUDE=%~dp0fake-claude.cmd"
set "PACX_BOT_GEMINI=%~dp0fake-gemini.cmd"
cd /d "%~dp0.."
if exist "%PACX_BOT_HOME%" rmdir /s /q "%PACX_BOT_HOME%"
echo === A. green evidence: T7 must pass Gate 2 automatically ===
node bot.mjs run T7
node bot.mjs status
echo === B. evidence removed: T8 must stay at Gate 2 ===
del "%A%\reports\latest-matrix.json"
node bot.mjs run T8
node bot.mjs status
echo === decisions.json ===
type "%PACX_BOT_HOME%\decisions.json"
echo === C. questions: T9 records a question, Hugo answers, bot applies and retests ===
node -e "const fs=require('fs');const now=new Date().toISOString();const c=(site,flow)=>({site,flow,status:'PASS',reason:'ok',evidence:[],steps:[],durationMs:1});fs.writeFileSync(process.argv[1],JSON.stringify({overall:'PASS',endedAt:now,counts:{pass:2},results:[c('SG','login-storefront'),c('SG','purchase')]}))" "%A%\reports\latest-matrix.json"
set FAKE_QUESTIONS=1
node bot.mjs run T9
set FAKE_QUESTIONS=
node test\answer-helper.mjs "%T%\outputs\reports\T9" "Price must be hidden, show Contact owner"
node bot.mjs answers T9
node test\answer-helper.mjs "%T%\outputs\reports\T9"
node bot.mjs answers T9
node bot.mjs status
