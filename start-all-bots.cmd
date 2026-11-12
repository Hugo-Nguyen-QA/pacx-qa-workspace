@echo off
set "PATH=C:\nvm4w\nodejs;C:\Users\ACER\AppData\Local\nvm\v26.12.1;%PATH%"
title PACX 3-Bot Unified Runner
node "%~dp0lib\start-all.mjs" %*
