# One-time pairing by the platform operator using the pre-verified host key.
param([Parameter(Mandatory=$true)][ValidatePattern('^[a-zA-Z0-9._@-]+$')][string]$Server)
$ErrorActionPreference='Stop'
if ($Server.StartsWith('-')) {throw 'Invalid host'}
$homeDir=Join-Path $env:LOCALAPPDATA 'HekmatOwner'
[void][IO.Directory]::CreateDirectory($homeDir)
$pin=Join-Path $homeDir 'operator-request.pub'
$der=& "$env:SystemRoot\System32\OpenSSH\ssh.exe" -o StrictHostKeyChecking=yes -o ForwardAgent=no -T $Server 'base64 -w0 /var/lib/hekmat-atelier-live/state/operator-request.pub'
if ($LASTEXITCODE -ne 0) {throw 'Pairing failed'}
$bytes=[Convert]::FromBase64String($der)
if($bytes.Length -ne 44 -or [BitConverter]::ToString($bytes,0,12) -ne '30-2A-30-05-06-03-2B-65-70-03-21-00'){throw 'Invalid operator key'}
if(!(Test-Path -LiteralPath $pin)){
  $f=[IO.File]::Open($pin,[IO.FileMode]::CreateNew)
  try {$f.Write($bytes,0,$bytes.Length);$f.Flush($true)} finally {$f.Dispose()}
}
if([Convert]::ToBase64String([IO.File]::ReadAllBytes($pin)) -cne $der){throw 'Different operator key. No replacement allowed.'}
Write-Output 'PAIRED'
