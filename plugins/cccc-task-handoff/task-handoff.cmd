@echo off
setlocal
if not defined CCCC_NODE_EXE set "CCCC_NODE_EXE=node"
"%CCCC_NODE_EXE%" "%~dp0scripts\task-handoff.mjs" %*
exit /b %errorlevel%
