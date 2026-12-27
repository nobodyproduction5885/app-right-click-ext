[CmdletBinding(SupportsShouldProcess=$true)]
param([string]$BinaryDirectory)
$ErrorActionPreference='Stop'
if (-not $BinaryDirectory) {
    if (Test-Path (Join-Path $PSScriptRoot 'capture-native-bridge.exe')) { $BinaryDirectory=$PSScriptRoot }
    else { $BinaryDirectory=Join-Path (Split-Path $PSScriptRoot -Parent) 'release\windows-portable' }
}
$Expected=Join-Path ([IO.Path]::GetFullPath($BinaryDirectory)) 'native-host.json'
$Key='HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.nobodyworld.capture'
if (Test-Path $Key) {
    $Registered=(Get-Item $Key).GetValue('')
    if (-not [string]::Equals($Registered,$Expected,[StringComparison]::OrdinalIgnoreCase)) { throw 'The registered path belongs to a different installation. Nothing was removed.' }
    if ($PSCmdlet.ShouldProcess('This installation only','Remove Edge native-host registration')) { Remove-Item -LiteralPath $Key }
}
Write-Host 'The capture database, backups, extension outbox and client grants were not deleted.'
