@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0..\.."
dotnet build "%~dp0JpDict.Cli\JpDict.Cli.csproj" -c Debug -nologo -v q
if errorlevel 1 (
  if not exist "%~dp0JpDict.Cli\bin\Debug\net8.0\JpDict.Cli.exe" (
    echo 构建失败，没有可启动的程序。
    pause
    exit /b 1
  )
)
"%~dp0JpDict.Cli\bin\Debug\net8.0\JpDict.Cli.exe" %*
