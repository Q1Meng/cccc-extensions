@echo off
setlocal
set "PY="
if defined CCCC_PYTHON if exist "%CCCC_PYTHON%" set "PY=%CCCC_PYTHON%"
if not defined PY for /f "delims=" %%P in ('where py 2^>nul') do if not defined PY set "PY=%%P"
if not defined PY for /f "delims=" %%P in ('where python 2^>nul') do if not defined PY set "PY=%%P"
if not defined PY set "PY=python"
"%PY%" -X utf8 "%~dp0kit.py" magpie-install
set "rc=%errorlevel%"
pause
exit /b %rc%
