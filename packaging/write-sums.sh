#!/bin/bash
# Vole for macOS - list the checksums of every Mac package file in a folder.
#
#   packaging/write-sums.sh OUTPUT_DIR
#
# Writes OUTPUT_DIR/SHA256SUMS over the zip, disk image and source archive
# files that are there. build-macos-app.sh and source-archive.sh both call it,
# so the list is complete whichever ran last.

set -euo pipefail

cd "${1:?usage: write-sums.sh OUTPUT_DIR}"
files=()
for f in Vole-*-macos.zip Vole-*-macos.dmg Vole-*-source.tar.gz; do
    [[ -f "$f" ]] && files+=("$f")
done
if [[ ${#files[@]} -eq 0 ]]; then
    echo "write-sums: no Vole package files in $PWD." >&2
    exit 1
fi

# Linux has sha256sum; not every macOS does, but all of them have shasum.
if command -v sha256sum > /dev/null 2>&1; then
    sum=(sha256sum)
else
    sum=(shasum -a 256)
fi
"${sum[@]}" -- "${files[@]}" > SHA256SUMS.new
mv -f SHA256SUMS.new SHA256SUMS
