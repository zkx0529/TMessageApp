@echo off
setlocal
title TMessage Server
cd /d "%~dp0"
chcp 65001 >nul

echo.
echo   ============================================
echo    TMessage Server - starting (foreground)
echo   ============================================
echo.

rem ---- Pick Node.js: bundled runtime first, then system PATH ----
set "NODE_EXE="
if exist "%~dp0runtime\node.exe" set "NODE_EXE=%~dp0runtime\node.exe"
if not defined NODE_EXE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE_EXE=node"
)
if not defined NODE_EXE (
  echo   [ERROR] Node.js not found, and no bundled runtime\node.exe either.
  echo   Please install Node.js 22.5 or newer:
  echo     Download: https://nodejs.org/en/download
  echo     Or run:   winget install OpenJS.NodeJS.LTS
  echo   Then double-click start.bat again.
  echo.
  pause
  exit /b 1
)

rem ---- Version check: need Node ^>= 22.5 (built-in node:sqlite) ----
"%NODE_EXE%" -e "const p=process.versions.node.split('.').map(Number);process.exit(p[0]>22||(p[0]===22&&p[1]>=5)?0:1)" >nul 2>nul
if errorlevel 1 (
  echo   [ERROR] Node.js version is too old. TMessage needs Node.js 22.5 or newer.
  for /f "delims=" %%v in ('"%NODE_EXE%" --version 2^>nul') do echo   Found: %%v  ^(%NODE_EXE%^)
  echo   Please upgrade: https://nodejs.org/en/download
  echo   Or run:         winget install OpenJS.NodeJS.LTS
  echo.
  pause
  exit /b 1
)
for /f "delims=" %%v in ('"%NODE_EXE%" --version') do set "NODE_VER=%%v"
echo   Node.js %NODE_VER%  (%NODE_EXE%)
echo.

rem ---- Optional settings (uncomment and edit) ----
rem set "PORT=3000"
rem set "TM_HOST=0.0.0.0"
rem Invite code: leave unset for auto-generated code on first run
rem (printed in this window and saved to data\config.json).
rem set "TM_INVITE_CODE=change-me-to-your-own-code"
rem set "TM_INVITE_CODE=off"          (open registration, no invite code)
rem set "TM_REGISTRATION=closed"      (close registration)
rem set "TM_DATA_DIR=%ProgramData%\TMessage"
rem set "TM_UPLOAD_DAILY_MB=500"
rem set "TM_OPEN=0"                   (do not auto-open the browser)
rem set "TM_SKIP_FIREWALL_PROMPT=1"   (never ask about the firewall)

if not defined TM_OPEN set "TM_OPEN=1"

rem ---- Optional: open Windows Firewall for LAN access ----
rem Asks once per start, defaults to No after 5 seconds.
rem Adding a rule needs an Administrator PowerShell; the script explains if not.
if not defined TM_SKIP_FIREWALL_PROMPT (
  set "FW_PORT=%PORT%"
  if not defined FW_PORT set "FW_PORT=3000"
  echo   LAN access needs Windows Firewall to allow inbound TCP %FW_PORT%.
  choice /C YN /T 5 /D N /M "  Add firewall rule now (needs Administrator)? [Y/N, default N in 5s]"
  if not errorlevel 2 (
    powershell -ExecutionPolicy Bypass -File "%~dp0windows\open-firewall.ps1" -Port %FW_PORT%
    echo.
  )
)

echo   Starting... the invite code and URLs will be printed below.
echo   Press Ctrl+C to stop.
echo.
"%NODE_EXE%" --no-warnings server.js

if errorlevel 1 (
  echo.
  echo   TMessage stopped unexpectedly. Check the messages above.
  pause
)

endlocal
