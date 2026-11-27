@echo off
set "PATH=C:\nvm4w\nodejs;C:\Users\ACER\AppData\Local\nvm\v26.12.1;%PATH%"
title PACX 3-Bot Unified Runner
if not exist "%~dp0dist\lib\start-all.js" call npm --prefix "%~dp0" run build
node "%~dp0dist\lib\start-all.js" %*
