#!/bin/bash
# Once per release, never for individual accounts. No overwrites or activation.
set -euo pipefail
[[ $EUID = 0 && $# = 1 && -d $1 ]]
src=$(realpath "$1")
base=/opt/hekmat
exe=Hekmat-Atelier-Setup-Windows10-11-x64.exe
[[ -d $base && ! -L $base && $(stat -c %u "$base") = 0 ]]
for d in "$base/installers" "$base/installers/0.4.0" "$base/official-v1"; do
  if [[ ! -e $d ]]; then install -d -m755 "$d"; fi
  [[ ! -L $d && -d $d && $(stat -c %u "$d") = 0 && -z $(find "$d" -maxdepth 0 -perm /022) ]]
done
publish(){
  local input=$1 dest=$2 digest=$3 tmp
  [[ -f $input && ! -L $input && ! -L $dest ]]
  if [[ ! -e $dest ]]; then
    tmp=$(mktemp "$dest.XXXXXX")
    install -m644 "$input" "$tmp"
    if [[ $(sha256sum "$tmp"|cut -d' ' -f1) != "$digest" ]]; then rm -- "$tmp"; return 1; fi
    ln "$tmp" "$dest"
    rm -- "$tmp"
  fi
  [[ -f $dest && $(stat -c %u "$dest") = 0 && $(sha256sum "$dest"|cut -d' ' -f1) = "$digest" ]]
}
publish "$src/1.jpg" "$base/official-v1/1.jpg" 3c51ccb58ffdbf34259162c42ff9b20f58f82351ba51bb31bc12e66566dc84d9
publish "$src/2.jpg" "$base/official-v1/2.jpg" 35979479fa4f22bc69f1098e156eda42f4844a24db2c5c791d2f6e7f1cb8cec7
publish "$src/$exe" "$base/installers/0.4.0/$exe" 3e43f96eabd6c1f8f3b9355e799901e79b28622cef827b00eaceb6f3d731ddd1
echo 'COMMON ASSETS VERIFIED - NO POLICY CHANGE'
