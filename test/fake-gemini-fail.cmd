@echo off
set FAKE_KIND=gemini-fail
node "%~dp0fake-cli.mjs" %*
