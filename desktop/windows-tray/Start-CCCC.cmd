@echo off
if /i "%~1"=="--check" goto check
if /i "%~1"=="--no-open" goto background
start "" "%~dp0CCCC-Tray.exe" --start
exit /b %errorlevel%
:background
"%~dp0CCCC-Tray.exe" --start --no-open --quiet
exit /b %errorlevel%
:check
"%~dp0CCCC-Tray.exe" --check
exit /b %errorlevel%
