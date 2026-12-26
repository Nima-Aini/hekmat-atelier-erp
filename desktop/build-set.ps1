param([Parameter(Mandatory=$true)][string]$Destination, [switch]$Demo)
$ErrorActionPreference = 'Stop'
if (Test-Path $Destination) { throw 'Choose a new directory' }
if ($env:HEKMAT_PUBLIC_KEY) { throw 'Clear HEKMAT_PUBLIC_KEY. Machine policy supplies operational trust.' }
try {
    foreach ($edition in @('modern','legacy64','legacy32')) {
        $folder = Join-Path $Destination $edition
        $options = @('--demo')
        if (!$Demo) { $options += '--common' }
        if ($edition -ne 'modern') { $options += '--win7' }
        if ($edition -eq 'legacy32') { $options += '--ia32' }
        node --import tsx desktop/build.mjs $folder @options
        if ($LASTEXITCODE -ne 0) { throw "Build failed for $edition" }
        $env:HEKMAT_PUBLIC_KEY = Join-Path $Destination 'modern/demo/trust.pem'
        Copy-Item "$folder/*.exe" $Destination
    }
    Copy-Item "$Destination/modern/demo" "$Destination/demo" -Recurse
    $files = @(Get-ChildItem "$Destination/*.exe")
    $files += Get-ChildItem "$Destination/demo/*.hekmat"
    $files | ForEach-Object {
        $name = if ($_.Extension -eq '.exe') { $_.Name } else { 'demo/' + $_.Name }
        (Get-FileHash $_.FullName).Hash.ToLowerInvariant() + '  ' + $name
    } | Set-Content "$Destination/SHA256SUMS.txt" -Encoding ASCII
} finally {
    Remove-Item Env:HEKMAT_PUBLIC_KEY -ErrorAction SilentlyContinue
}
