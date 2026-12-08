# prepare-python.ps1 - provision the bundled Python runtime used by the built-in studia backend.
# Downloads a portable CPython (embeddable) into runtime\python, bootstraps pip and installs
# studia\requirements.txt. Safe to re-run; exits non-zero only when it really cannot proceed.
param(
    [string]$Root = (Split-Path -Parent $MyInvocation.MyCommand.Path),
    [string]$PythonVersion = '3.12.8',
    [switch]$Force,
    [switch]$NoPlaywright,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$runtime = Join-Path $Root 'runtime\python'
$exe = Join-Path $runtime 'python.exe'
$ready = Join-Path $runtime 'READY.txt'
$req = Join-Path $Root 'studia\requirements.txt'
$logFile = Join-Path $Root ('logs\prepare-python-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')

function Say([string]$text, [string]$color = 'White') {
    if (-not $Quiet) { Write-Host $text -ForegroundColor $color }
}
function Log([string]$text) {
    $line = '[' + (Get-Date -Format 'HH:mm:ss') + '] ' + $text
    Say $line 'DarkGray'
    try {
        $dir = Split-Path -Parent $logFile
        if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
        Add-Content -Path $logFile -Value $line -Encoding UTF8
    } catch { }
}
function Get-File([string]$url, [string]$out) {
    $dir = Split-Path -Parent $out
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    Remove-Item $out -Force -ErrorAction SilentlyContinue
    try {
        Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing -TimeoutSec 300
    } catch {
        Log ('  download failed (' + $url + '): ' + $_.Exception.Message + ' -> curl fallback')
        & "$env:SystemRoot\System32\curl.exe" -L --fail --retry 2 --connect-timeout 30 --max-time 600 -o $out $url
        if ($LASTEXITCODE -ne 0) { throw ('download failed: ' + $url) }
    }
    if (-not (Test-Path $out) -or (Get-Item $out).Length -lt 1024) { throw ('download too small: ' + $out) }
}

try {
    if ((Test-Path $exe) -and (Test-Path $ready) -and -not $Force) {
        Say '  * Python runtime already present (runtime\python)' 'Green'
        exit 0
    }
    if (-not (Test-Path $req)) { throw 'studia\requirements.txt not found - run from the app root' }

    Log ('Python ' + $PythonVersion + ' -> ' + $runtime)
    if ($Force -and (Test-Path $runtime)) { Remove-Item $runtime -Recurse -Force }

    $zip = Join-Path $env:TEMP ('python-' + $PythonVersion + '-embed-amd64.zip')
    $urls = @(
        ('https://www.python.org/ftp/python/' + $PythonVersion + '/python-' + $PythonVersion + '-embed-amd64.zip'),
        ('https://registry.npmmirror.com/-/binary/python/' + $PythonVersion + '/python-' + $PythonVersion + '-embed-amd64.zip')
    )
    $ok = $false
    foreach ($u in $urls) {
        try { Get-File $u $zip; $ok = $true; break } catch { Log ('  mirror failed: ' + $u) }
    }
    if (-not $ok) { throw 'could not download the embeddable Python package' }

    if (Test-Path $runtime) { Remove-Item $runtime -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $runtime | Out-Null
    Expand-Archive -Path $zip -DestinationPath $runtime -Force
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path $exe)) { throw 'python.exe missing after extraction' }

    # The embeddable distribution disables site-packages; enable it so pip/compat imports work.
    $pth = Get-ChildItem $runtime -Filter 'python*._pth' | Select-Object -First 1
    if ($pth) {
        $lines = Get-Content $pth.FullName
        $lines = $lines | ForEach-Object { if ($_ -eq '#import site') { 'import site' } else { $_ } }
        if (-not ($lines -match '^Lib\\site-packages$')) { $lines = @($lines) + 'Lib\site-packages' }
        Set-Content -Path $pth.FullName -Value $lines -Encoding ASCII
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $runtime 'Lib\site-packages') | Out-Null

    Log 'bootstrapping pip ...'
    $getpip = Join-Path $env:TEMP 'get-pip.py'
    Get-File 'https://bootstrap.pypa.io/get-pip.py' $getpip
    & $exe $getpip --no-warn-script-location --disable-pip-version-check
    if ($LASTEXITCODE -ne 0) { throw 'get-pip.py failed' }
    Remove-Item $getpip -Force -ErrorAction SilentlyContinue

    Log 'installing studia requirements (may take a few minutes) ...'
    $indexes = @('https://pypi.org/simple', 'https://pypi.tuna.tsinghua.edu.cn/simple')
    $installed = $false
    foreach ($idx in $indexes) {
        & $exe -m pip install --no-warn-script-location --disable-pip-version-check --no-input -r $req -i $idx
        if ($LASTEXITCODE -eq 0) { $installed = $true; break }
        Log ('  pip failed against ' + $idx + ', trying next mirror')
    }
    if (-not $installed) { throw 'pip install failed on every mirror' }

    if (-not $NoPlaywright -and (Select-String -Path $req -Pattern 'playwright' -Quiet)) {
        Log 'installing Chromium for Playwright (optional, used by the Q&A/slider helpers) ...'
        try {
            & $exe -m playwright install chromium
            if ($LASTEXITCODE -ne 0) { Log '  playwright install returned non-zero (ignored)' }
        } catch { Log ('  playwright install skipped: ' + $_.Exception.Message) }
    }

    & $exe -c "import sys, requests, lxml, docx, Crypto; print('deps ok')" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'python dependency import check failed' }
    $ver = (& $exe -c "import sys; print(sys.version.split()[0])") -join ''
    Set-Content -Path $ready -Value ('python ' + $ver + ' @ ' + (Get-Date -Format 'o')) -Encoding UTF8
    Say ('  * Python runtime ready: ' + $ver) 'Green'
    Log 'done'
    exit 0
} catch {
    Say ('  ! Python runtime setup failed: ' + $_.Exception.Message) 'Yellow'
    Log ('failed: ' + $_.Exception.Message)
    exit 1
}