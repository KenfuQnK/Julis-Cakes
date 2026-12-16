@echo off
setlocal
cd /d "%~dp0"

start "Julis Cakes API" cmd /k "cd /d ""%~dp0"" && npm run server:start"

for /f %%P in ('powershell -NoProfile -Command "$port=8081; while (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { $port++ }; $port"') do set "EXPO_PORT=%%P"

call npm run start:dev-client -- --port %EXPO_PORT%
if errorlevel 1 (
  echo.
  echo Expo could not start. Check the error above and confirm the API window is running.
  pause
)
