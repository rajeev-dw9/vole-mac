#!/bin/bash
# Vole for macOS - write the source archive that goes out with the app.
#
#   packaging/source-archive.sh [OUTPUT_DIR]      (default: ./dist)
#
# GPL-3.0 asks whoever passes on the programs to pass on, or offer, their
# source. This puts the checkout's source (tracked files and new files that
# are not ignored; no build output) into Vole-<version>-macos-source.tar.gz and
# lists it in SHA256SUMS. "macos" is in the name because the Linux edition has
# the same version and its own source.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/.." && pwd)"
out="${1:-$root/dist}"
version="$(sed -n 's/^VERSION="\([0-9][0-9.]*\)"$/\1/p' "$root/vole" | head -1)"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
    echo "source-archive: could not read VERSION from the vole script." >&2
    exit 1
}
git -C "$root" rev-parse --git-dir > /dev/null 2>&1 || {
    echo "source-archive: needs the git checkout to know which files are source." >&2
    exit 1
}

mkdir -p "$out"
name="Vole-$version-macos-source"
list="$(mktemp)"
trap 'rm -f -- "$list"' EXIT
# Files deleted from the checkout but still in the index are left out.
(cd "$root" && git ls-files -z --cached --others --exclude-standard) |
    (cd "$root" && while IFS= read -r -d '' f; do
        if [[ -e "$f" || -L "$f" ]]; then printf '%s\0' "$f"; fi
    done) > "$list"
# The same archive from GNU tar (Linux) and bsdtar (macOS): no option that only
# one of them has.
stage="$(mktemp -d)"
trap 'rm -f -- "$list"; rm -rf -- "$stage"' EXIT
mkdir "$stage/$name"
(cd "$root" && tar -cf - --null -T "$list") | (cd "$stage/$name" && tar -xf -)
# The archive must not record who built it; the two tars spell that differently.
if [[ "$(tar --version 2> /dev/null)" == *"GNU tar"* ]]; then
    anonymous=(--owner=0 --group=0 --numeric-owner)
else
    anonymous=(--uid 0 --gid 0 --uname '' --gname '')
fi
tar -C "$stage" "${anonymous[@]}" -czf "$out/$name.tar.gz" "$name"
chmod 644 "$out/$name.tar.gz"
"$here/write-sums.sh" "$out"
ls -l "$out/$name.tar.gz"
