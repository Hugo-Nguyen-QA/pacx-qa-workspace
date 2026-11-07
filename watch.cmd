@echo off
rem Starts the PACX QA Bot watch loop (scan every 30 min, Mon-Fri 08:00-18:00 Asia/Saigon) in this window.
title PACX QA Bot - watch
node "%~dp0bot.mjs" watch %*
