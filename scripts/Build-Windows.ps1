[CmdletBinding()]
param([switch]$SkipInstaller)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$Root = Split-Path $PSScriptRoot -Parent
if ($env:OS -ne 'Windows_NT') { throw 'Run this build on Windows with the MSVC Rust toolchain.' }
function Invoke-Checked {
    param([string]$File, [string[]]$Arguments)
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File exited with code $LASTEXITCODE. The build was not accepted." }
}
Push-Location $Root
try {
    foreach ($tool in @('node.exe', 'npm.cmd', 'cargo.exe', 'rustc.exe')) {
        if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is required. Read docs/WINDOWS.md before continuing." }
    }
    $NodeMajor = [int]((& node.exe -p 'process.versions.node.split(".")[0]'))
    if ($NodeMajor -lt 22 -or ($NodeMajor -eq 22 -and [int]((& node.exe -p 'process.versions.node.split(".")[1]')) -lt 16)) { throw 'Node.js 22.16 or later is required.' }
    $Version = & rustc.exe -vV
    if ($LASTEXITCODE -ne 0) { throw 'Unable to inspect Rust toolchain.' }
    $HostLine = @($Version | Where-Object { $_ -like 'host: *' })[0]
    $Target = $HostLine.Substring(6).Trim()
    if ($Target -ne 'x86_64-pc-windows-msvc') { throw 'This initial Windows build targets x64 MSVC. ARM64 and GNU targets are not validated.' }
    $Portable = Join-Path $Root 'release\windows-portable'
    $Processes = @(Get-Process -Name 'nobodyworld-capture','capture-service','capture-mcp' -ErrorAction SilentlyContinue)
    foreach ($Process in $Processes) {
        $ProcessPath = $null
        try { $ProcessPath = $Process.Path } catch { }
        if ($ProcessPath -and $ProcessPath.StartsWith($Portable, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Quit the existing portable companion/MCP session before rebuilding. No process was stopped.'
        }
    }
    Invoke-Checked 'npm.cmd' @('ci','--ignore-scripts','--no-audit','--no-fund')
    Invoke-Checked 'npm.cmd' @('run','verify')
    # No native lockfile is fabricated in the source ZIP. Bootstrap once, then lock.
    if (-not (Test-Path 'Cargo.lock')) {
        Write-Host 'Resolving native dependencies for the first time. Review and retain the resulting Cargo.lock.'
        Invoke-Checked 'cargo.exe' @('generate-lockfile')
    }
    Invoke-Checked 'cargo.exe' @('fmt','--all')
    Invoke-Checked 'cargo.exe' @('test','--workspace','--exclude','capture-desktop','--locked')
    Invoke-Checked 'cargo.exe' @('build','--release','--package','capture-tools','--locked')
    $Binaries = Join-Path $Root 'apps\desktop\src-tauri\binaries'
    New-Item -ItemType Directory -Force -Path $Binaries | Out-Null
    $Names = @('capture-native-bridge','capture-cli','capture-mcp','capture-service')
    foreach ($Name in $Names) {
        Copy-Item -LiteralPath (Join-Path $Root "target\release\$Name.exe") -Destination (Join-Path $Binaries "$Name-$Target.exe") -Force
    }
    Push-Location (Join-Path $Root 'apps\desktop')
    try {
        if (Test-Path 'package-lock.json') { Invoke-Checked 'npm.cmd' @('ci','--no-audit','--no-fund') }
        else {
            Write-Host 'Resolving desktop UI dependencies. Review and retain the resulting apps/desktop/package-lock.json.'
            Invoke-Checked 'npm.cmd' @('install','--no-audit','--no-fund')
        }
        Invoke-Checked 'npm.cmd' @('run','build')
        if ($SkipInstaller) { Invoke-Checked 'npm.cmd' @('run','tauri','--','build','--no-bundle','--','--locked') }
        else { Invoke-Checked 'npm.cmd' @('run','tauri','--','build','--bundles','nsis','--','--locked') }
    } finally { Pop-Location }
    New-Item -ItemType Directory -Force -Path $Portable | Out-Null
    foreach ($Name in ($Names + @('nobodyworld-capture'))) {
        Copy-Item -LiteralPath (Join-Path $Root "target\release\$Name.exe") -Destination $Portable -Force
    }
    foreach ($Name in @('Register-EdgeHost.ps1','Unregister-EdgeHost.ps1')) { Copy-Item (Join-Path $PSScriptRoot $Name) $Portable -Force }
    if (-not (Test-Path (Join-Path $Portable 'bridge-config.json'))) {
        '{"autoStart":false}' | Set-Content -LiteralPath (Join-Path $Portable 'bridge-config.json') -Encoding ASCII
    }
    Get-ChildItem -LiteralPath $Portable -Filter '*.exe' | Get-FileHash -Algorithm SHA256 | Format-Table -AutoSize
    Write-Host "Windows build generated at $Portable. Installation, Edge native handoff and focus behavior still require acceptance."
} finally { Pop-Location }
