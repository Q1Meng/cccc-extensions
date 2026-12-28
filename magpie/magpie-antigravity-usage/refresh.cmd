@echo off
cd /d "%~dp0"
if not defined CCCC_NODE_EXE set "CCCC_NODE_EXE=node"
"%CCCC_NODE_EXE%" "%~dp0refresh.js"
if errorlevel 1 pause
