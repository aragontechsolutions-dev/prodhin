# ─────────────────────────────────────────────────────────────────────────
# Genera la APK release de Prodhin con el número de versión correcto.
#
# La carpeta android/ se genera con "expo prebuild" y NO se actualiza sola
# cuando cambiás "version" en app.json: versionName/versionCode quedan
# congelados en lo que había al hacer el prebuild (ej. 1.1.5 / 1). Este
# script los sincroniza con app.json antes de compilar:
#   versionName = "1.1.12"
#   versionCode = 1*10000 + 1*100 + 12 = 10112   (siempre creciente)
#
# Uso (desde la raíz del repo, C:\dev\prodhin):
#   .\apps\mobile\scripts\build-release.ps1
# ─────────────────────────────────────────────────────────────────────────

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$MobileDir = Split-Path -Parent $ScriptDir
$AppJson = Join-Path $MobileDir "app.json"
$VersionTs = Join-Path $MobileDir "src\lib\appVersion.ts"
$Gradle = Join-Path $MobileDir "android\app\build.gradle"

if (-not (Test-Path $Gradle)) {
  Write-Error "No existe android\app\build.gradle. Corre primero: cd apps\mobile; npx expo prebuild --platform android"
}

# 1. Versión de app.json y de appVersion.ts (deben coincidir)
$Version = (Get-Content $AppJson -Raw | ConvertFrom-Json).expo.version
$TsMatch = Select-String -Path $VersionTs -Pattern "APP_VERSION = '([0-9.]+)'"
$TsVersion = $TsMatch.Matches[0].Groups[1].Value
if ($Version -ne $TsVersion) {
  Write-Error "app.json dice $Version pero appVersion.ts dice $TsVersion. Hace git pull o corregilos."
}

$Parts = $Version.Split('.') | ForEach-Object { [int]$_ }
$VersionCode = $Parts[0] * 10000 + $Parts[1] * 100 + $Parts[2]

# 2. Sincronizar build.gradle
$Content = Get-Content $Gradle -Raw
$Content = [regex]::Replace($Content, 'versionCode\s+\d+', "versionCode $VersionCode")
$Content = [regex]::Replace($Content, 'versionName\s+"[^"]*"', "versionName `"$Version`"")
[System.IO.File]::WriteAllText($Gradle, $Content, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Version $Version (versionCode $VersionCode) aplicada a build.gradle" -ForegroundColor Cyan

# 3. Compilar
Push-Location (Join-Path $MobileDir "android")
try {
  .\gradlew assembleRelease
  if ($LASTEXITCODE -ne 0) { Write-Error "Fallo el build de gradle." }
} finally {
  Pop-Location
}

Write-Host ""
Write-Host "APK $Version generada. Publicala con:" -ForegroundColor Green
Write-Host "  .\apps\mobile\scripts\publish-release.ps1 -Version $Version -Notes `"...`"" -ForegroundColor Gray
