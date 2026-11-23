@echo off
rem Starts all bots with no window (same as the Startup shortcut). Stop: powershell -ExecutionPolicy Bypass -File tools\stop-all.ps1
wscript.exe //B //nologo "%~dp0autostart-hidden.vbs"
