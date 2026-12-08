@echo off
rem Know Learning v1.19.0
rem Copyright (c) 2026 Yu Mile. All rights reserved.
rem SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
rem Powered by DeepSeek (AI-assisted development)
rem ChaoxingHomework one-time environment preparation (ASCII only; Chinese text is in messages.json)
setlocal EnableExtensions
chcp 65001 >nul
title ChaoxingHomework - Prepare
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS%" set "PS=powershell.exe"
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0prepare.ps1" %*
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" (
    "%PS%" -NoProfile -ExecutionPolicy Bypass -Command "$m = Get-Content -Raw -Encoding UTF8 '%~dp0messages.json' | ConvertFrom-Json; Write-Host $m.cmd.prepareFailed -ForegroundColor Red"
) else (
    "%PS%" -NoProfile -ExecutionPolicy Bypass -Command "$m = Get-Content -Raw -Encoding UTF8 '%~dp0messages.json' | ConvertFrom-Json; Write-Host $m.cmd.prepareWindowHint -ForegroundColor Green"
)
if not "%CX_NO_PAUSE%"=="1" pause
endlocal & exit /b %RC%
