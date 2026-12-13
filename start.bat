@echo off
cd /d "%~dp0"
dotnet build "%~dp0Viwer.csproj" -c Debug -nologo -v q
if errorlevel 1 (
  if not exist "%~dp0bin\Debug\net8.0-windows10.0.19041.0\Viwer.exe" (
    echo 构建失败，没有可启动的程序。
    pause
    exit /b 1
  )
)
start "" "%~dp0bin\Debug\net8.0-windows10.0.19041.0\Viwer.exe"
