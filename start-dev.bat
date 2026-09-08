@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 扁平化看图工具 - 开发模式

echo.
echo   开发模式：
echo     前端 Vite 开发服务器  http://localhost:5173
echo     后端 API 服务         http://localhost:8787
echo   修改 src 下的代码会自动热更新
echo.

start "后端 API" cmd /c "node server\index.js"
call npm run dev
