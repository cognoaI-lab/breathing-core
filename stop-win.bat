@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
set PORT=7788
cd /d "%~dp0"

echo 正在让它停下……
set FOUND=
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%PORT%" ^| findstr "LISTENING"') do (
  set FOUND=%%a
)

if "!FOUND!"=="" (
  echo 现在没有在跳（端口 %PORT% 没有进程在监听）。
) else (
  echo 找到 PID: !FOUND!
  taskkill /PID !FOUND! /T /F >nul 2>nul
  if errorlevel 1 (
    echo 停止失败，可能权限不够，试试用管理员身份运行本文件。
  ) else (
    echo 已停止。心里记下的东西保存在本目录的 .state 里，下次起来接着用。
  )
)

echo.
echo （本窗口 5 秒后自动关闭）
timeout /t 5 /nobreak >nul
endlocal
