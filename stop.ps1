
# Copyright (c) 2026 Yu Mile. All rights reserved.
# SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
# Powered by DeepSeek (AI-assisted development)
# Stop the portable ChaoxingHomework background server (ASCII only; Chinese text in stop-messages.json)
$ErrorActionPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$msgFile = Join-Path $root 'stop-messages.json'
$m = $null
try { $m = Get-Content -LiteralPath $msgFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { }
function Say($key, $fallback) {
    $text = $fallback
    if ($m -and $m.PSObject.Properties.Name -contains $key) { $text = [string]$m.$key }
    Write-Host $text
}
Say 'start' 'Stopping the background service...'

# Preferred source of truth: pid files written by start.ps1 / server.mjs
$pids = New-Object System.Collections.ArrayList
$dataDir = Join-Path $root 'data'
foreach ($name in @('server.json', 'app.pid')) {
    $f = Join-Path $dataDir $name
    if (-not (Test-Path -LiteralPath $f)) { continue }
    try {
        if ($name -eq 'app.pid') {
            $v = (Get-Content -LiteralPath $f -Raw).Trim()
            if ($v -match '^\d+$') { [void]$pids.Add([int]$v) }
        } else {
            $j = Get-Content -LiteralPath $f -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($j.pid -and [int]$j.pid -gt 0) { [void]$pids.Add([int]$j.pid) }
        }
    } catch { }
}

$procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'"
foreach ($p in $procs) {
    $cl = [string]$p.CommandLine
    if ($cl -and $cl.Contains($root) -and $cl -match 'app[\\/]server\.mjs') { [void]$pids.Add([int]$p.ProcessId) }
}
$unique = @($pids | Sort-Object -Unique)
$stopped = New-Object System.Collections.ArrayList
foreach ($id in $unique) {
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($null -eq $proc) { continue }
    if ($proc.ProcessName -ne 'node') { continue }
    try { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue; [void]$stopped.Add([string]$id) } catch { }
}
if ($stopped.Count -eq 0) {
    Say 'none' 'No running service was found.'
} else {
    Say 'stopped' ('Stopped the background service.')
    Remove-Item -LiteralPath (Join-Path $dataDir 'server.json') -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $dataDir 'app.pid') -Force -ErrorAction SilentlyContinue
}
Say 'done' 'You can close this window now.'
