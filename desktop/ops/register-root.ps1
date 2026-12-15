# Elevated Windows PowerShell, native OS bitness. Public key only.
param([Parameter(Mandatory=$true)][string]$PublicPem,[Parameter(Mandatory=$true)][string]$Fingerprint)
$ErrorActionPreference='Stop'
if ($env:PROCESSOR_ARCHITEW6432) { throw 'Use native PowerShell' }
$der=[Convert]::FromBase64String(([IO.File]::ReadAllText($PublicPem) -replace '-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s',''))
$hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($der)).Replace('-','').ToLowerInvariant()
if ($der.Length -ne 44 -or [BitConverter]::ToString($der,0,12) -ne '30-2A-30-05-06-03-2B-65-70-03-21-00') { throw 'Expected Ed25519 SPKI' }
if ($hash -ne $Fingerprint -or $der.Length -ne 44 -or $hash -eq '6dab5520d81e909d33ee17034b3ec56ea29107e6d4d46e39b30c9e6eff5ee604') { throw 'Root fingerprint mismatch' }
$path='HKLM:\SOFTWARE\HEKMAT\Offline'
if (!(Test-Path $path)) { New-Item $path -Force | Out-Null }
$existing=(Get-ItemProperty -LiteralPath $path -Name PlatformRoot -ErrorAction SilentlyContinue).PlatformRoot
if ($null -ne $existing) {
    if ($existing -cne [Convert]::ToBase64String($der)) { throw 'A different platform root is already registered' }
    Write-Output "Verified SHA256=$hash"
    return
}
New-ItemProperty -Path $path -Name PlatformRoot -PropertyType String -Value ([Convert]::ToBase64String($der)) | Out-Null
if ((Get-ItemProperty -LiteralPath $path -Name PlatformRoot).PlatformRoot -cne [Convert]::ToBase64String($der)) { throw 'Root read-back failed' }
Write-Output "Verified SHA256=$hash"
