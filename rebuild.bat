@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo   重新构建前端...
call npm run build
echo   完成。
pause
