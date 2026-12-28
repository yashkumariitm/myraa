$ErrorActionPreference = "Stop"

# One-click Windows PC builder for Myraa (Tauri v2 + NSIS .exe + MSI + Python sidecar).
# Prerequisites on Windows 10/11:
#   - Node.js 22+
#   - Python 3.12+
#   - Rust (rustup) + Visual Studio Build Tools (C++ workload)

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RootDir

Write-Host "[Myraa Windows] Checking Python venv..." -ForegroundColor Cyan
$VenvPy = Join-Path $RootDir ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPy)) {
    python -m venv .venv
}

Write-Host "[Myraa Windows] Installing Python sidecar dependencies..." -ForegroundColor Cyan
& $VenvPy -m pip install --upgrade pip
& $VenvPy -m pip install pyinstaller pypdf pdfplumber pillow yt-dlp certifi tzdata playwright sounddevice

Write-Host "[Myraa Windows] Building standalone Python sidecar (mayra-backend-x86_64-pc-windows-msvc.exe)..." -ForegroundColor Cyan
$env:MAYRA_BINARY_NAME = "mayra-backend-x86_64-pc-windows-msvc"
& $VenvPy -m PyInstaller --clean --noconfirm --distpath (Join-Path $RootDir "dist-sidecar") --workpath (Join-Path $RootDir "build-sidecar") (Join-Path $RootDir "mayra-backend.spec")

$BinDir = Join-Path $RootDir "src-tauri\binaries"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
$BuiltSidecar = Join-Path $RootDir "dist-sidecar\mayra-backend-x86_64-pc-windows-msvc.exe"
if (-not (Test-Path $BuiltSidecar)) {
    throw "Expected sidecar binary missing at $BuiltSidecar"
}
Copy-Item -Force $BuiltSidecar (Join-Path $BinDir "mayra-backend-x86_64-pc-windows-msvc.exe")

Write-Host "[Myraa Windows] Smoke-testing sidecar..." -ForegroundColor Cyan
& (Join-Path $BinDir "mayra-backend-x86_64-pc-windows-msvc.exe") health

Write-Host "[Myraa Windows] Installing npm dependencies..." -ForegroundColor Cyan
if (Test-Path (Join-Path $RootDir "package-lock.json")) {
    npm ci
} else {
    npm install
}

Write-Host "[Myraa Windows] Building Tauri Windows installers (.exe NSIS & .msi)..." -ForegroundColor Cyan
npx --yes @tauri-apps/cli build --bundles nsis,msi --config src-tauri/tauri.windows.conf.json

Write-Host ""
Write-Host "[Myraa Windows] Done! Installers created under:" -ForegroundColor Green
Write-Host "  src-tauri\target\release\bundle\nsis\" -ForegroundColor Yellow
Write-Host "  src-tauri\target\release\bundle\msi\" -ForegroundColor Yellow
