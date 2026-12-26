@echo off
setlocal
set NODE_OPTIONS=
set NODE_PATH=
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -File "%~dp0approve.ps1"
if errorlevel 1 pause
