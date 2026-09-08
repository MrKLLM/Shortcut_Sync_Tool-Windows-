@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 扁平化看图工具

echo.
echo   ============================================
echo     扁平化看图工具 Flat View Linker
echo   ============================================
echo.

if not exist "node_modules" (
    echo   [1/2] 首次运行，正在安装依赖，请稍候...
    call npm install --no-audit --no-fund
)

if not exist "dist\index.html" (
    echo   [1/2] 正在构建前端...
    call npm run build
)

echo   [2/2] 启动本地服务 http://localhost:8787
echo   关闭本窗口即可停止服务
echo.
start "" http://localhost:8787
node server\index.js
pause
