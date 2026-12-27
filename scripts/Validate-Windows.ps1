[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$Root=Split-Path $PSScriptRoot -Parent
Push-Location $Root
try {
    foreach($Required in @('Cargo.lock','apps\desktop\package-lock.json')) { if(-not(Test-Path $Required)){throw "$Required is missing. Complete dependency bootstrap first."} }
    & npm.cmd run verify; if($LASTEXITCODE -ne 0){throw 'TypeScript validation failed.'}
    & cargo.exe fmt --all -- --check; if($LASTEXITCODE -ne 0){throw 'Rust formatting check failed.'}
    & cargo.exe test --workspace --exclude capture-desktop --locked; if($LASTEXITCODE -ne 0){throw 'Native tests failed.'}
    & cargo.exe check --workspace --all-targets --locked; if($LASTEXITCODE -ne 0){throw 'Native compilation check failed.'}
    Push-Location 'apps\desktop'
    try { & npm.cmd run build; if($LASTEXITCODE -ne 0){throw 'Desktop production build failed.'} } finally{Pop-Location}
    & (Join-Path $Root 'release\windows-portable\capture-cli.exe') doctor
    if($LASTEXITCODE -ne 0){throw 'Live companion diagnostics failed.'}
    Write-Host 'Automated checks complete. Execute docs/WINDOWS_ACCEPTANCE.md before claiming installed Windows/Edge acceptance.'
} finally{Pop-Location}
