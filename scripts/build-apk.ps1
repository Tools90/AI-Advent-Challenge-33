param(
    [string]$Sdk = "D:\Soft\Android\SDK",
    [string]$OutputApk = "D:\Soft\apk\app-debug.apk",
    [switch]$Prebuild
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$mobileDir = Join-Path $projectRoot "apps\mobile"
$androidDir = Join-Path $mobileDir "android"

if (-not (Test-Path -LiteralPath $Sdk)) {
    throw "Android SDK not found: $Sdk"
}
if (-not (Test-Path -LiteralPath $mobileDir)) {
    throw "Mobile app directory not found: $mobileDir"
}

$env:ANDROID_HOME = $Sdk
$env:ANDROID_SDK_ROOT = $Sdk
if (-not $env:JAVA_HOME -or -not (Test-Path -LiteralPath $env:JAVA_HOME)) {
    $javaHome = "C:\Program Files\Java\jdk-21.0.12"
    if (Test-Path -LiteralPath $javaHome) {
        $env:JAVA_HOME = $javaHome
    }
}

$npx = (Get-Command npx.cmd -ErrorAction SilentlyContinue).Source
if (-not $npx) {
    $candidate = "C:\Program Files\nodejs\npx.cmd"
    if (Test-Path -LiteralPath $candidate) {
        $npx = $candidate
    }
}

if ($Prebuild -or -not (Test-Path -LiteralPath (Join-Path $androidDir "gradlew.bat"))) {
    if (-not $npx) {
        throw "npx.cmd not found. Install Node.js or add it to PATH."
    }
    Write-Host "Prebuilding Android project..."
    Push-Location -LiteralPath $mobileDir
    try {
        if ($Prebuild) {
            & $npx expo prebuild --platform android --no-install --clean
        } else {
            & $npx expo prebuild --platform android --no-install
        }
        if ($LASTEXITCODE -ne 0) {
            throw "expo prebuild failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
}

Write-Host "Building debug APK..."
Push-Location -LiteralPath $androidDir
try {
    & .\gradlew.bat assembleDebug --no-daemon
    if ($LASTEXITCODE -ne 0) {
        throw "Gradle build failed with exit code $LASTEXITCODE"
    }
} finally {
    Pop-Location
}

$builtApk = Join-Path $androidDir "app\build\outputs\apk\debug\app-debug.apk"
if (-not (Test-Path -LiteralPath $builtApk)) {
    throw "Built APK not found: $builtApk"
}

$outputDir = Split-Path -Parent $OutputApk
New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
Copy-Item -LiteralPath $builtApk -Destination $OutputApk -Force

$file = Get-Item -LiteralPath $OutputApk
Write-Host ("APK ready: {0} ({1:N0} bytes)" -f $file.FullName, $file.Length)
Write-Host "Now run start-emulator.cmd"
