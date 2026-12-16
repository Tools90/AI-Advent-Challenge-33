param(
    [string]$ApiUrl = "http://188.119.123.210",
    [int]$Port = 8081
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$mobileDir = Join-Path $projectRoot "apps\mobile"
if (-not (Test-Path -LiteralPath $mobileDir)) {
    throw "Mobile app directory not found: $mobileDir"
}

$listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($listener) {
    Write-Host "Port $Port is already in use. Metro may already be running." -ForegroundColor Yellow
    exit 0
}

$npx = (Get-Command npx.cmd -ErrorAction SilentlyContinue).Source
if (-not $npx) {
    $candidate = "C:\Program Files\nodejs\npx.cmd"
    if (Test-Path -LiteralPath $candidate) {
        $npx = $candidate
    }
}
if (-not $npx) {
    throw "npx.cmd not found. Install Node.js or add it to PATH."
}

$env:EXPO_PUBLIC_API_URL = $ApiUrl
Write-Host "Starting Metro on port $Port"
Write-Host "API URL: $ApiUrl"
Write-Host "Keep this window open, then run start-emulator.cmd"
Set-Location -LiteralPath $mobileDir
& $npx expo start --offline --port $Port
