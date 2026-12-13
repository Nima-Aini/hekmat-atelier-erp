# Elevated Windows PowerShell, native OS bitness. Public key only.
param([Parameter(Mandatory=$true)][string]$PublicPem,[Parameter(Mandatory=$true)][string]$Fingerprint)
$ErrorActionPreference='Stop'
if ($env:PROCESSOR_ARCHITEW6432) { throw 'Use native PowerShell' }
$der=[Convert]::FromBase64String(([IO.File]::ReadAllText($PublicPem) -replace '-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s',''))
$hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($der)).Replace('-','').ToLowerInvariant()
if ($hash -ne $Fingerprint -or $der.Length -ne 44 -or $hash -eq '6dab5520d81e909d33ee17034b3ec56ea29107e6d4d46e39b30c9e6eff5ee604') { throw 'Root fingerprint mismatch' }
$path='HKLM:\SOFTWARE\HEKMAT\Offline'
if (!(Test-Path $path)) { New-Item $path -Force | Out-Null }
New-ItemProperty -Path $path -Name PlatformRoot -PropertyType String -Value ([Convert]::ToBase64String($der)) | Out-Null
