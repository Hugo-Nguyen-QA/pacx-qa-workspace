@echo off
rem Run by the "PACX bots" Startup shortcut (tools\autostart.ps1). Waits for the network, then starts every bot.
cd /d "%~dp0.."
if not exist logs mkdir logs
rem keep the log small: one previous copy above 5 MB
if exist logs\start-all.log for %%A in (logs\start-all.log) do if %%~zA GTR 5000000 move /y logs\start-all.log logs\start-all.old.log >nul
timeout /t 20 /nobreak >nul
echo ===== %date% %time% autostart >> logs\start-all.log
call start-all-bots.cmd --no-open >> logs\start-all.log 2>&1
