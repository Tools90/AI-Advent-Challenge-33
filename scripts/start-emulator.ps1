param(
    [string]$Avd = "Medium_Phone_API_37.0",
    [string]$Apk = "D:\Soft\apk\app-debug.apk",
    [int]$MetroPort = 8081,
    [switch]$SkipMetroCheck,
    [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"
$sdk = "D:\Soft\Android\SDK"
$adb = Join-Path $sdk "platform-tools\adb.exe"
$emulator = Join-Path $sdk "emulator\emulator.exe"

if (-not (Test-Path -LiteralPath $adb)) {
    throw "adb.exe not found: $adb"
}
if (-not (Test-Path -LiteralPath $emulator)) {
    throw "emulator.exe not found: $emulator"
}

function Get-EmulatorSerial {
    $lines = & $adb devices
    foreach ($line in $lines) {
        if ($line -match '^(emulator-\d+)\s+device$') {
            return $Matches[1]
        }
    }
    return $null
}

$serial = Get-EmulatorSerial
if (-not $serial) {
    $avds = @(& $emulator -list-avds)
    if ($avds -notcontains $Avd) {
        throw "AVD not found: $Avd. Available: $($avds -join ', ')"
    }
    Write-Host "Starting emulator $Avd..."
    Start-Process -FilePath $emulator -ArgumentList @("-avd", $Avd, "-no-boot-anim") | Out-Null
} else {
    Write-Host "Using running emulator $serial"
}

$deviceDeadline = (Get-Date).AddSeconds(180)
while (-not $serial -and (Get-Date) -lt $deviceDeadline) {
    Start-Sleep -Seconds 2
    $serial = Get-EmulatorSerial
}
if (-not $serial) {
    throw "Emulator did not appear within 180 seconds."
}

$bootDeadline = (Get-Date).AddSeconds(180)
$booted = $false
while ((Get-Date) -lt $bootDeadline) {
    $state = (& $adb -s $serial shell getprop sys.boot_completed 2>$null | Out-String).Trim()
    if ($state -eq "1") {
        $booted = $true
        break
    }
    Start-Sleep -Seconds 2
}
if (-not $booted) {
    throw "Emulator $serial did not finish booting within 180 seconds."
}
Write-Host "Emulator $serial is ready"

if (-not $SkipMetroCheck) {
    $metro = Get-NetTCPConnection -LocalPort $MetroPort -State Listen -ErrorAction SilentlyContinue
    if (-not $metro) {
        throw "Metro is not listening on port $MetroPort. Start start-metro.cmd first and wait for it to become ready."
    }
}

& $adb -s $serial reverse "tcp:$MetroPort" "tcp:$MetroPort" | Out-Null

if (-not $SkipInstall) {
    if (-not (Test-Path -LiteralPath $Apk)) {
        throw "APK not found: $Apk"
    }
    Write-Host "Installing $Apk ..."
    & $adb -s $serial install -r -d $Apk
    if ($LASTEXITCODE -ne 0) {
        throw "adb install failed with exit code $LASTEXITCODE"
    }
}

& $adb -s $serial shell wm dismiss-keyguard | Out-Null
& $adb -s $serial shell am force-stop com.ainotes.mobile | Out-Null
& $adb -s $serial shell am start -n com.ainotes.mobile/.MainActivity
if ($LASTEXITCODE -ne 0) {
    throw "Failed to launch com.ainotes.mobile on $serial"
}
Write-Host "Launched com.ainotes.mobile on $serial"
