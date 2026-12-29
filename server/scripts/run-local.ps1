# BINU 서버 · 로컬 개발 실행 (PowerShell · Windows)
#
# 로컬 uvicorn · 0.0.0.0:8000 · 두 폰이 같은 Wi-Fi 에서 접근 가능
# 사용법: pwsh server/scripts/run-local.ps1
# 또는 · uv sync 후 · 직접 uvicorn 실행

param(
    [int]$Port = 8000,
    [string]$BindAddr = "0.0.0.0"
)

# Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass 필요할 수 있음.

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverDir = Split-Path -Parent $scriptDir

Set-Location $serverDir

Write-Host "─────────────────────────────────────────" -ForegroundColor Cyan
Write-Host " BINU 서버 · 로컬 개발 모드" -ForegroundColor Cyan
Write-Host "─────────────────────────────────────────" -ForegroundColor Cyan

# 1. uv 설치 확인
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Write-Host "⚠️  uv 미설치 · pip install uv 또는 https://astral.sh/uv" -ForegroundColor Yellow
    exit 1
}

# 2. 의존성 sync
Write-Host "▶ uv sync ..." -ForegroundColor Green
uv sync

# 3. 로컬 IP 확인 (참고용)
$localIp = (Get-NetIPAddress -AddressFamily IPv4 -PrefixOrigin Dhcp | Where-Object { $_.IPAddress -notmatch '^169\.' } | Select-Object -First 1).IPAddress
if (-not $localIp) {
    $localIp = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -match '^192\.168\.' -or $_.IPAddress -match '^10\.' } | Select-Object -First 1).IPAddress
}

Write-Host ""
Write-Host "📡 접근 URL" -ForegroundColor Cyan
Write-Host "   PC 로컬:        http://localhost:$Port"
if ($localIp) {
    Write-Host "   물리 폰용:      http://${localIp}:$Port"
}
Write-Host "   Android 에뮬:    http://10.0.2.2:$Port"
Write-Host ""
Write-Host "🔌 방화벽 · Windows Defender · TCP $Port 인바운드 허용 필요할 수 있음" -ForegroundColor Yellow
Write-Host "   New-NetFirewallRule -DisplayName 'BINU dev' -Direction Inbound -LocalPort $Port -Protocol TCP -Action Allow" -ForegroundColor Gray
Write-Host ""
Write-Host "▶ uvicorn 시작 ..." -ForegroundColor Green
Write-Host ""

uv run uvicorn binu_server.main:app --host $BindAddr --port $Port --reload
