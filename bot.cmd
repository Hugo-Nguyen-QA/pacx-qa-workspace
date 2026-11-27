@echo off
if not exist "%~dp0dist\bot.js" call npm --prefix "%~dp0" run build
node "%~dp0dist\bot.js" %*
