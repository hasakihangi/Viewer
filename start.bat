@echo off
chcp 65001 >nul
cd /d "%~dp0"

tasklist /fi "imagename eq Viewer.exe" 2>nul | find /i "Viewer.exe" >nul
if not errorlevel 1 (
  taskkill /im Viewer.exe >nul 2>&1
  ping -n 2 127.0.0.1 >nul
  tasklist /fi "imagename eq Viewer.exe" 2>nul | find /i "Viewer.exe" >nul
  if not errorlevel 1 (
    taskkill /f /im Viewer.exe >nul 2>&1
    ping -n 2 127.0.0.1 >nul
  )
)

dotnet build "%~dp0Viewer.csproj" -c Debug -nologo -v q
if errorlevel 1 (
  if not exist "%~dp0bin\Debug\net10.0-windows10.0.19041.0\Viewer.exe" (
    echo 构建失败，没有可启动的程序。
    pause
    exit /b 1
  )
)
start "" "%~dp0bin\Debug\net10.0-windows10.0.19041.0\Viewer.exe"
