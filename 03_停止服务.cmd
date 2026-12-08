@echo off
rem Know Learning v1.19.0
rem Copyright (c) 2026 Yu Mile. All rights reserved.
rem SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
rem Powered by DeepSeek (AI-assisted development)
chcp 65001 >nul
title ChaoxingHomework - Stop
setlocal
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS%" set "PS=powershell.exe"
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop.ps1"
if not "%CX_NO_PAUSE%"=="1" pause
endlocal