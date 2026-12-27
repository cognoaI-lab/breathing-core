@echo off
chcp 65001 >nul
setlocal
set PORT=7788
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo 没找到 Node.js。
  echo 请先安装 Node.js 18 或更高版本：https://nodejs.org/
  echo.
  pause
  exit /b 1
)

echo 正在唤醒呼吸之芯……
powershell -NoProfile -Command "Start-Process -FilePath 'node' -ArgumentList 'run.js','--serve=%PORT%' -WorkingDirectory '%CD%' -WindowStyle Hidden"
timeout /t 2 /nobreak >nul

start "" "http://127.0.0.1:%PORT%"

echo.
echo 观测窗：http://127.0.0.1:%PORT%
echo 让心停下来：双击 stop-win.bat
echo.
echo （本窗口 5 秒后自动关闭）
timeout /t 5 /nobreak >nul
endlocal
