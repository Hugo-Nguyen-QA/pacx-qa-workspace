@echo off
rem Starts the PACX QA Bot watch loop (scan every 30 min, Mon-Fri 08:00-18:00 Asia/Saigon) in this window.
title PACX QA Bot - watch
if not exist "%~dp0dist\bot.js" call npm --prefix "%~dp0" run build
node "%~dp0dist\bot.js" watch %*
