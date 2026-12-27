[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId,[switch]$SkipInstaller)
$ErrorActionPreference='Stop'
& (Join-Path $PSScriptRoot 'Build-Windows.ps1') -SkipInstaller:$SkipInstaller
& (Join-Path $PSScriptRoot 'Register-EdgeHost.ps1') -ExtensionId $ExtensionId
$Root=Split-Path $PSScriptRoot -Parent
Start-Process -FilePath (Join-Path $Root 'release\windows-portable\nobodyworld-capture.exe')
Write-Host 'Companion opened for explicit setup. Pair this Edge profile in Settings; routine capture will not open windows.'
