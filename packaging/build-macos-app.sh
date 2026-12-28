#!/bin/bash
# Vole for macOS - build Vole.app and the file you share.
#
#   packaging/build-macos-app.sh [OUTPUT_DIR]      (default: ./dist)
#
# Runs on Linux or macOS; needs Go and Python 3 (and zip, except on a Mac). It
# writes:
#   Vole-<version>-macos.zip             Vole.app plus "READ ME FIRST.txt"
#   Vole-<version>-macos-source.tar.gz   the source, when this is a git checkout
#   SHA256SUMS
# and, only when run on a Mac (where the tool exists), also
#   Vole-<version>-macos.dmg             the same app in a disk image
# Files already in OUTPUT_DIR are replaced only once the whole build worked.
#
# The app is universal: every program inside it carries an Apple silicon and
# an Intel slice. Nothing is downloaded. The bundle is sealed with an ad-hoc
# signature (codesign on a Mac, adhoc_sign.py elsewhere): without the seal macOS
# calls a downloaded app damaged. There is no developer identity in it, so
# Gatekeeper still asks before the first launch (the read-me says what to click).
#
# On Linux the same source and the same Go give the same zip, byte for byte.
# Set SOURCE_DATE_EPOCH to change the date stored in it.
#
# Layout of the bundle:
#   Vole.app/Contents/Info.plist
#   Vole.app/Contents/MacOS/Vole                  the app (cmd/voleapp)
#   Vole.app/Contents/_CodeSignature/CodeResources      the seal
#   Vole.app/Contents/Resources/vole.icns
#   Vole.app/Contents/Resources/THIRD-PARTY-NOTICES.md  licences of the Go modules
#   Vole.app/Contents/Resources/engine/vole       the engine's entry script
#   Vole.app/Contents/Resources/engine/bin/…      commands + analyze-go, status-go
#   Vole.app/Contents/Resources/engine/lib/…

set -euo pipefail
# The zip stores file permissions, so they must not depend on who builds; and
# every account on the Mac has to be able to read the seal.
umask 022

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/.." && pwd)"
out="${1:-$root/dist}"
BUNDLE_ID="io.github.vole.Vole"

fail() {
    echo "build-macos-app: $1" >&2
    exit 1
}

on_mac=false
[[ "$(uname -s)" == Darwin ]] && on_mac=true
command -v go > /dev/null 2>&1 || fail "Go is not on PATH (needs the version in go.mod or newer)."
command -v python3 > /dev/null 2>&1 || fail "python3 is not on PATH."
[[ "$on_mac" == true ]] || command -v zip > /dev/null 2>&1 || fail "zip is not installed."
[[ -f "$here/vole.icns" ]] || fail "packaging/vole.icns is missing (packaging/make_icns.py makes it)."
[[ -f "$root/vole" && -d "$root/lib" && -d "$root/cmd/voleapp" ]] || fail "run this from a Vole for macOS checkout."

version="$(sed -n 's/^VERSION="\([0-9][0-9.]*\)"$/\1/p' "$root/vole" | head -1)"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "could not read VERSION from the vole script."
codename="$(sed -n 's/^VERSION_NAME="\([A-Za-z]*\)"$/\1/p' "$root/vole" | head -1)"
[[ -n "$codename" ]] || fail "could not read VERSION_NAME from the vole script."
name="Vole-$version-macos"
# Only a Mac can make the disk image, so one that is already here would stay
# beside a newer zip it does not match.
[[ "$on_mac" == true || ! -e "$out/$name.dmg" ]] || fail "$out holds $name.dmg from an earlier build on a Mac. Move it away or use another folder."

work="$(mktemp -d "${TMPDIR:-/tmp}/vole-macos-build.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT
app="$work/stage/Vole.app"
engine="$app/Contents/Resources/engine"
mkdir -p "$app/Contents/MacOS" "$engine/bin" "$work/thin" "$work/out" "$out"
# The archives are written from inside other folders, so a relative OUTPUT_DIR
# has to be made absolute here.
out="$(cd "$out" && pwd)"

# ---- programs: two slices each, joined into one universal file -------------
build_universal() {
    local pkg="$1" dest="$2" name
    name="$(basename "$dest")"
    local arch
    for arch in amd64 arm64; do
        (cd "$root" && CGO_ENABLED=0 GOOS=darwin GOARCH="$arch" GOFLAGS=-buildvcs=false \
            go build -trimpath -ldflags "-s -w" -o "$work/thin/$name-$arch" "$pkg") || fail "go build $pkg ($arch) failed."
    done
    python3 "$here/fatbin.py" "$dest" "$work/thin/$name-amd64" "$work/thin/$name-arm64" || fail "could not join $name."
    chmod 755 "$dest"
}
build_universal ./cmd/analyze "$engine/bin/analyze-go"
build_universal ./cmd/status "$engine/bin/status-go"
build_universal ./cmd/voleapp "$app/Contents/MacOS/Vole"

# The oldest macOS Vole supports, as the README says; the Finder refuses to
# start the app on anything older instead of letting it crash. It is the same
# number whichever Go is installed, so a Go whose programs need a newer macOS
# stops the build here.
min_macos="$(sed -n 's/.*MAX_RELEASE_MINOS:-\([0-9.]*\)}.*/\1/p' "$root/scripts/check_release_minos.sh" | head -1)"
[[ "$min_macos" =~ ^[0-9]+\.[0-9]+$ ]] || fail "could not read the minimum macOS from scripts/check_release_minos.sh."
for program in "$engine/bin/analyze-go" "$engine/bin/status-go" "$app/Contents/MacOS/Vole"; do
    needs="$(python3 "$here/fatbin.py" --info "$program" | sed -n 's/.*macOS>=\([0-9.?]*\).*/\1/p')"
    newest="$(printf '%s\n' "$needs" "$min_macos" | sort -t. -k1,1n -k2,2n | tail -1)"
    [[ -n "$needs" && "$needs" != *"?"* && "$newest" == "$min_macos" ]] ||
        fail "$(basename "$program") needs macOS ${newest:-unknown}, but Vole promises $min_macos. Use the Go in go.mod, or change the promise (check_release_minos.sh, README.md, CONTRIBUTING.md)."
done

# ---- the engine: scripts only, as they are in the checkout ------------------
cp "$root/vole" "$engine/vole"
cp "$root"/bin/*.sh "$engine/bin/"
cp -R "$root/lib" "$engine/lib"
for f in LICENSE NOTICE README.md appfiles.json; do
    [[ -f "$root/$f" ]] && cp "$root/$f" "$engine/$f"
done
chmod 755 "$engine/vole" "$engine"/bin/*.sh
find "$engine" -name '.DS_Store' -delete
cp "$root/LICENSE" "$app/Contents/Resources/LICENSE"
[[ -f "$root/NOTICE" ]] && cp "$root/NOTICE" "$app/Contents/Resources/NOTICE"

# The licences of the Go modules linked into the programs ask to go with them.
"$here/third-party-notices.sh" "$app/Contents/Resources/THIRD-PARTY-NOTICES.md" || fail "could not collect the licences of the Go modules."
cp "$here/vole.icns" "$app/Contents/Resources/vole.icns"

# ---- Info.plist -----------------------------------------------------------------
# LSUIElement: the app is a small local server that opens its window in your
# browser, so it shows no Dock icon and never "bounces" waiting for a window.
cat > "$app/Contents/Info.plist" << PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>en</string>
    <key>CFBundleExecutable</key>
    <string>Vole</string>
    <key>CFBundleIdentifier</key>
    <string>$BUNDLE_ID</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>Vole</string>
    <key>CFBundleDisplayName</key>
    <string>Vole</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>$version</string>
    <key>CFBundleVersion</key>
    <string>$version</string>
    <key>CFBundleIconFile</key>
    <string>vole</string>
    <key>LSMinimumSystemVersion</key>
    <string>$min_macos</string>
    <key>LSUIElement</key>
    <true/>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>NSAppleEventsUsageDescription</key>
    <string>Vole opens Terminal to run the cleanup steps you choose.</string>
    <key>NSHumanReadableCopyright</key>
    <string>GPL-3.0. A fork of Mole CLI by tw93 and contributors; not affiliated with the Mole project.</string>
</dict>
</plist>
PLIST
printf 'APPL????' > "$app/Contents/PkgInfo"

chmod -R u+rwX,go+rX,go-w "$app"

# ---- read-me for the people you share it with -----------------------------------
sed -e "s/@VERSION@/$version/g" -e "s/@CODENAME@/$codename/g" -e "s/@MIN_MACOS@/$min_macos/g" "$here/READ-ME-FIRST.txt" > "$work/stage/READ ME FIRST.txt"

# ---- seal the bundle with an ad-hoc signature; nothing in it may change after ---
if [[ "$on_mac" == true ]]; then
    # codesign treats programs under Resources as plain files, so they are
    # signed on their own first.
    for tool in analyze-go status-go; do
        codesign --force --sign - --identifier "$BUNDLE_ID.$tool" "$engine/bin/$tool" || fail "ad-hoc signing $tool failed."
    done
    codesign --force --sign - "$app" || fail "ad-hoc signing failed."
    codesign --verify --deep --strict "$app" || fail "the signed bundle does not verify."
else
    python3 "$here/adhoc_sign.py" "$app" || fail "ad-hoc signing failed."
fi

# ---- the files to share, moved to the output folder only when all exist ---------
if [[ "$on_mac" == true ]]; then
    # ditto keeps the signature's extended attributes; zip(1) may not.
    (cd "$work/stage" && ditto -c -k --sequesterRsrc . "$work/out/$name.zip") || fail "could not write the zip."
    hdiutil create -quiet -volname "Vole $version" -srcfolder "$work/stage" -ov -format UDZO "$work/out/$name.dmg" || fail "could not write the disk image."
else
    # One fixed date, time zone and order, so anybody can rebuild the zip and
    # compare. 1 December 2026 00:00 UTC unless SOURCE_DATE_EPOCH says otherwise.
    python3 -c 'import os, sys
when = int(sys.argv[2])
for folder, _dirs, names in os.walk(sys.argv[1], topdown=False):
    for name in names + ["."]:
        os.utime(os.path.join(folder, name), (when, when))' "$work/stage" "${SOURCE_DATE_EPOCH:-1796083200}" || fail "could not set the file dates."
    # -X drops extra file attributes; permissions (the executable bits) are
    # stored by default.
    (cd "$work/stage" && find "READ ME FIRST.txt" Vole.app -print | LC_ALL=C sort | TZ=UTC zip -q -X -@ "$work/out/$name.zip") || fail "could not write the zip."
fi

# GPL-3.0: the source goes out with the programs.
if git -C "$root" rev-parse --git-dir > /dev/null 2>&1; then
    "$here/source-archive.sh" "$work/out" > /dev/null || fail "could not write the source archive."
else
    echo "build-macos-app: not a git checkout, so no source archive was made. Add $name-source.tar.gz before you share the app." >&2
fi

mv -f "$work/out/"* "$out/"
"$here/write-sums.sh" "$out" || fail "could not write SHA256SUMS."
echo "Vole $version ($codename) for macOS $min_macos or newer:"
ls -l "$out"
