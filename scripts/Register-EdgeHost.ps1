[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId,
    [string]$BinaryDirectory,
    [switch]$ReplaceRegistration,
    [switch]$EnableOnDemandStart
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if ($env:OS -ne 'Windows_NT') { throw 'Native registration is Windows-only.' }
if (-not $BinaryDirectory) {
    if (Test-Path (Join-Path $PSScriptRoot 'capture-native-bridge.exe')) { $BinaryDirectory=$PSScriptRoot }
    else { $BinaryDirectory=Join-Path (Split-Path $PSScriptRoot -Parent) 'release\windows-portable' }
}
$Directory=(Resolve-Path -LiteralPath $BinaryDirectory).Path
$Executable=Join-Path $Directory 'capture-native-bridge.exe'
if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { throw 'Build the native executable before registering it.' }
$Manifest=Join-Path $Directory 'native-host.json'
$Key='HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.nobodyworld.capture'
if (Test-Path $Key) {
    $Current=(Get-Item $Key).GetValue('')
    if ($Current -and $Current -ne $Manifest -and -not $ReplaceRegistration) { throw 'Another installation is registered. Use -ReplaceRegistration only after reviewing its location.' }
}
$Origins=@("chrome-extension://$ExtensionId/")
if (Test-Path -LiteralPath $Manifest) {
    $Previous=Get-Content -LiteralPath $Manifest -Raw | ConvertFrom-Json
    if ($Previous.name -ne 'com.nobodyworld.capture') { throw 'Refusing to replace an unrelated manifest.' }
    foreach ($Origin in @($Previous.allowed_origins)) {
        if ($Origin -notmatch '^chrome-extension://[a-p]{32}/$') { throw 'Existing native manifest contains an invalid allowed origin.' }
        $Origins += $Origin
    }
}
$Value=@{name='com.nobodyworld.capture';description='NobodyWorld local capture bridge';path=$Executable;type='stdio';allowed_origins=@($Origins | Select-Object -Unique)}
$Utf8=New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText($Manifest,($Value | ConvertTo-Json -Depth 5),$Utf8)
$Config=Join-Path $Directory 'bridge-config.json'
if ($EnableOnDemandStart) { [IO.File]::WriteAllText($Config,'{"autoStart":true}',$Utf8) }
elseif (-not (Test-Path $Config)) { [IO.File]::WriteAllText($Config,'{"autoStart":false}',$Utf8) }
New-Item -Path $Key -Force | Out-Null
Set-Item -Path $Key -Value $Manifest
Write-Host 'Registered the native host for the specified Edge extension. No capture permissions have been granted yet.'
Write-Host 'Open the companion, choose Settings > Pair an Edge profile, then paste that code into extension Settings.'
