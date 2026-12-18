@echo off
chcp 65001 >nul
title MyZLM MC Website
cd /d "%~dp0"

set WEB_PORT=3000

REM 候选地址统一在 addresses.json 里配置，后端自动探测谁在线就用谁。
REM 需要临时覆盖时，可设置下面这行（标签=地址,标签=地址），一般留空即可。
REM set MC_ADDRESSES=局域网=192.168.10.167:25565,ChmlFrp=8.134.162.189:8437

echo ============================================
echo   MyZLM MC Website (auto-detect server address)
echo   Address list: addresses.json
echo   Dashboard: http://localhost:%WEB_PORT%
echo ============================================
echo.

node "%~dp0server.js"
pause
