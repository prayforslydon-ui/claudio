# Compile Claudio puis l'installateur animé ClaudioSetup.exe.
# Usage (PowerShell, depuis le dossier du projet) :  .\build-installer.ps1
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
Set-Location $root

Write-Host "`n[1/3] Compilation de Claudio..." -ForegroundColor Cyan
npm install
npm run tauri build
if ($LASTEXITCODE -ne 0) { throw "La compilation de Claudio a échoué." }

$nsis = Get-ChildItem "$root\src-tauri\target\release\bundle\nsis\*-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $nsis) { throw "Installeur NSIS de Claudio introuvable." }
New-Item -ItemType Directory -Force "$root\installer\src-tauri\payload" | Out-Null
Copy-Item $nsis.FullName "$root\installer\src-tauri\payload\claudio-app-setup.exe" -Force
Write-Host "    -> embarque : $($nsis.Name)" -ForegroundColor DarkGray

Write-Host "`n[2/3] Compilation de l'installateur animé..." -ForegroundColor Cyan
Set-Location "$root\installer"
npm install
npm run tauri build -- --no-bundle
if ($LASTEXITCODE -ne 0) { Set-Location $root; throw "La compilation de l'installateur a échoué." }
Set-Location $root

Write-Host "`n[3/3] Finalisation..." -ForegroundColor Cyan
Copy-Item "$root\installer\src-tauri\target\release\ClaudioSetup.exe" "$root\ClaudioSetup.exe" -Force
$mb = [math]::Round((Get-Item "$root\ClaudioSetup.exe").Length / 1MB, 1)
Write-Host "`nTerminé : $root\ClaudioSetup.exe ($mb Mo)" -ForegroundColor Green
