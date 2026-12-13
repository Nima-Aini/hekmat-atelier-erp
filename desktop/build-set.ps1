param([Parameter(Mandatory=$true)][string]$Destination, [switch]$Demo)
$ErrorActionPreference = 'Stop'
if (Test-Path $Destination) { throw 'Choose a new directory' }
if ($Demo -and $env:HEKMAT_PUBLIC_KEY) { throw 'Remove production key setting for a demo build' }
if (!$Demo -and !$env:HEKMAT_PUBLIC_KEY) { throw 'Set HEKMAT_PUBLIC_KEY to the approved verification PEM' }
$existingKey = $env:HEKMAT_PUBLIC_KEY
try {
    foreach ($edition in @('modern','legacy64','legacy32')) {
        $folder = Join-Path $Destination $edition
        $options = @()
        if ($edition -ne 'modern') { $options += '--win7' }
        if ($edition -eq 'legacy32') { $options += '--ia32' }
        if ($Demo -and $edition -eq 'modern') { $options += '--demo' }
        node --import tsx desktop/build.mjs $folder @options
        if ($LASTEXITCODE -ne 0) { throw "Build failed for $edition" }
        if ($Demo) { $env:HEKMAT_PUBLIC_KEY = Join-Path $Destination 'modern/demo/trust.pem' }
        Copy-Item "$folder/*.exe" $Destination
    }
    if ($Demo) { Copy-Item "$Destination/modern/demo" "$Destination/demo" -Recurse }
    $files = @(Get-ChildItem "$Destination/*.exe")
    if ($Demo) { $files += Get-ChildItem "$Destination/demo/*.hekmat" }
    $files | ForEach-Object {
        $name = if ($_.Extension -eq '.exe') { $_.Name } else { 'demo/' + $_.Name }
        (Get-FileHash $_.FullName).Hash.ToLowerInvariant() + '  ' + $name
    } | Set-Content "$Destination/SHA256SUMS.txt" -Encoding ASCII
} finally {
    $env:HEKMAT_PUBLIC_KEY = $existingKey
}
