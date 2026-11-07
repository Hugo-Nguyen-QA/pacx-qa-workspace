@echo off
rem Live dashboard of the PACX QA Bot: http://127.0.0.1:3900 (which sub agent works on which task, slots, gates, cost).
title PACX QA Bot - dashboard
node "%~dp0bot.mjs" dashboard %*
