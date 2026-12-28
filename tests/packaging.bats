#!/usr/bin/env bats

# The package a person downloads, built once from a copy of the checkout. The
# output folder is given as a relative path, as the macOS app workflow does.

setup_file() {
    PROJECT_ROOT="$(cd "${BATS_TEST_DIRNAME}/.." && pwd)"
    export PROJECT_ROOT
    PKG="$(mktemp -d "${TMPDIR:-/tmp}/vole-packaging.XXXXXX")"
    export PKG

    command -v go > /dev/null 2>&1 || skip "go not available"
    command -v python3 > /dev/null 2>&1 || skip "python3 not available"
    [[ "$(uname -s)" == Darwin ]] || command -v zip > /dev/null 2>&1 || skip "zip not available"

    mkdir "$PKG/src" "$PKG/x"
    (cd "$PROJECT_ROOT" && tar -cf - --exclude ./.git --exclude ./dist --exclude './tests/tmp-*' .) | (cd "$PKG/src" && tar -xf -)
    git -C "$PKG/src" init -q
    # A checkout already holding an earlier release and its source archive.
    mkdir "$PKG/src/dist"
    echo old > "$PKG/src/dist/Vole-1.0.0-macos.zip"
    (cd "$PKG/src" && packaging/build-macos-app.sh dist) > "$PKG/build.log" 2>&1 || {
        cat "$PKG/build.log" >&2
        return 1
    }
    VERSION="$(sed -n 's/^VERSION="\(.*\)"$/\1/p' "$PROJECT_ROOT/vole")"
    export VERSION
    export DIST="$PKG/src/dist"
    (cd "$PKG/x" && unzip -q "$DIST/Vole-$VERSION-macos.zip")
}

teardown_file() {
    [[ -n "${PKG:-}" && "$PKG" == *vole-packaging.* ]] && rm -rf -- "$PKG"
}

plist_value() {
    python3 -c 'import plistlib, sys; print(plistlib.load(open(sys.argv[1], "rb"))[sys.argv[2]])' \
        "$PKG/x/Vole.app/Contents/Info.plist" "$1"
}

@test "a relative output folder gets the zip, the source archive and their checksums" {
    [ -s "$DIST/Vole-$VERSION-macos.zip" ]
    [ -s "$DIST/Vole-$VERSION-macos-source.tar.gz" ]
    run grep -c . "$DIST/SHA256SUMS"
    [ "$output" -ge 3 ]
    run grep -F "Vole-$VERSION-macos-source.tar.gz" "$DIST/SHA256SUMS"
    [ "$status" -eq 0 ]
    run grep -F "Vole-1.0.0-macos.zip" "$DIST/SHA256SUMS"
    [ "$status" -eq 0 ]
    if command -v sha256sum > /dev/null 2>&1; then
        run bash -c 'cd "$1" && sha256sum -c SHA256SUMS' _ "$DIST"
    else
        run bash -c 'cd "$1" && shasum -a 256 -c SHA256SUMS' _ "$DIST"
    fi
    [ "$status" -eq 0 ]
}

@test "the source archive holds source, not packages" {
    run tar -tzf "$DIST/Vole-$VERSION-macos-source.tar.gz"
    [ "$status" -eq 0 ]
    [[ "$output" == *"Vole-$VERSION-macos-source/packaging/build-macos-app.sh"* ]] || return 1
    [[ "$output" == *"Vole-$VERSION-macos-source/packaging/vole.icns"* ]] || return 1
    [[ "$output" != *"/dist/"* ]] || return 1
    [[ "$output" != *"bin/analyze-go"* ]] || return 1
}

@test "the source archive leaves out packages in any folder of the checkout" {
    # The files a build leaves in an output folder that is not called dist.
    mkdir "$PKG/src/release"
    cp "$DIST/Vole-$VERSION-macos.zip" "$DIST/Vole-$VERSION-macos-source.tar.gz" "$DIST/SHA256SUMS" "$PKG/src/release/"
    run bash -c 'cd "$1" && packaging/source-archive.sh release' _ "$PKG/src"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    run tar -tzf "$PKG/src/release/Vole-$VERSION-macos-source.tar.gz"
    rm -rf -- "$PKG/src/release"
    [ "$status" -eq 0 ]
    [[ "$output" == *"Vole-$VERSION-macos-source/packaging/build-macos-app.sh"* ]] || return 1
    [[ "$output" != *"/release/"* ]] || { echo "$output" | grep /release/; return 1; }
}

@test "the app in the zip is sealed and universal" {
    local app="$PKG/x/Vole.app"
    [ -s "$app/Contents/_CodeSignature/CodeResources" ]
    if [[ "$(uname -s)" == Darwin ]]; then
        run codesign --verify --deep --strict "$app"
    else
        run python3 "$PROJECT_ROOT/packaging/adhoc_sign.py" --verify "$app"
    fi
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    local program
    for program in MacOS/Vole Resources/engine/bin/analyze-go Resources/engine/bin/status-go; do
        [ -x "$app/Contents/$program" ]
        run python3 "$PROJECT_ROOT/packaging/fatbin.py" --info "$app/Contents/$program"
        [[ "$output" == *x86_64*arm64* ]] || return 1
    done
    [ -x "$app/Contents/Resources/engine/vole" ]
}

@test "the bundle has the version, the icon and the minimum macOS the README gives" {
    [ "$(plist_value CFBundleShortVersionString)" = "$VERSION" ]
    [ "$(plist_value CFBundleIconFile)" = "vole" ]
    cmp "$PROJECT_ROOT/packaging/vole.icns" "$PKG/x/Vole.app/Contents/Resources/vole.icns"
    local minimum
    minimum="$(plist_value LSMinimumSystemVersion)"
    grep -F "macOS ${minimum%%.*} or newer" "$PROJECT_ROOT/README.md"
    grep -F "macOS $minimum or newer" "$PKG/x/READ ME FIRST.txt"
}

@test "the read-me has no placeholders and names files that exist" {
    run grep -n '@[A-Z_]*@' "$PKG/x/READ ME FIRST.txt"
    [ "$status" -eq 1 ]
    local codename
    codename="$(sed -n 's/^VERSION_NAME="\(.*\)"$/\1/p' "$PROJECT_ROOT/vole")"
    grep -F "VOLE $VERSION \"$codename\" FOR MAC" "$PKG/x/READ ME FIRST.txt"
    grep -F "Vole-$VERSION-macos-source.tar.gz" "$PKG/x/READ ME FIRST.txt"
    # The link command must name the engine where the bundle really has it.
    grep -F "/Applications/Vole.app/Contents/Resources/engine/vole /usr/local/bin/vole" "$PKG/x/READ ME FIRST.txt"
}

@test "the read-me says Clean starts at once and asks only about ticked system caches" {
    local clean
    clean="$(sed -n '/^  \* Clean:/,/^  \* Optimize:/p' "$PKG/x/READ ME FIRST.txt" | tr -s ' \n' ' ')"
    [[ "$clean" == *"starts removing at once"* ]] || return 1
    [[ "$clean" == *'Only if you ticked "System caches" does Terminal ask'* ]] || return 1
    # The engine has that question in one place, behind the section's switch.
    run grep -c '^ *prompt_for_system_clean$' "$PROJECT_ROOT/bin/clean.sh"
    [ "$output" = 1 ]
    run grep -B 1 '^ *prompt_for_system_clean$' "$PROJECT_ROOT/bin/clean.sh"
    [[ "$output" == *'clean_section_enabled "System"'* ]] || return 1
}

@test "the NOTICE in the app names this release and what the fork added" {
    local notice="$PKG/x/Vole.app/Contents/Resources/NOTICE"
    local codename text
    codename="$(sed -n 's/^VERSION_NAME="\(.*\)"$/\1/p' "$PROJECT_ROOT/vole")"
    for text in "(Vole $VERSION, \"$codename\")" cmd/voleapp/ packaging/ \
        --skip-section --keep-trash --no-previews --fresh --limit --row-timeout; do
        grep -F -e "$text" "$notice" || { echo "missing: $text"; return 1; }
    done
}

@test "the README and NOTICE do not say that nothing runs on Linux" {
    run grep -E "neither the program nor|where the program and its" "$PROJECT_ROOT/README.md" "$PROJECT_ROOT/NOTICE"
    [ "$status" -eq 1 ]
    grep -F "has not been run on a Mac" "$PROJECT_ROOT/README.md"
    tr '\n' ' ' < "$PROJECT_ROOT/NOTICE" | grep -F "Nothing has been run on a real Mac."
}

@test "the README does not promise the Trash for apps Homebrew removes" {
    grep -F "An app installed by Homebrew is removed by Homebrew, for good" "$PROJECT_ROOT/README.md"
    # The engine does hand such an app to brew instead of the Trash.
    grep -E '^ *brew_uninstall_cask "\$cask_name"' "$PROJECT_ROOT/lib/uninstall/batch.sh"
}

@test "the licences of the Go modules go with the app" {
    local notices="$PKG/x/Vole.app/Contents/Resources/THIRD-PARTY-NOTICES.md"
    local module
    for module in charm.land/bubbletea/v2 github.com/shirou/gopsutil/v4 golang.org/x/sys "The Go runtime"; do
        grep -F "## $module" "$notices"
    done
    grep -F "The Go Authors" "$notices"
    grep -F "Apache License" "$notices"
}

@test "building the same source again gives the same zip" {
    [[ "$(uname -s)" != Darwin ]] || skip "ditto stores the build's own times"
    # A failed build must leave the earlier files alone, so ask for one first.
    local before after
    before="$(sha256sum < "$DIST/Vole-$VERSION-macos.zip")"
    mkdir -p "$PKG/no-go"
    printf '#!/bin/bash\nexit 1\n' > "$PKG/no-go/go"
    chmod +x "$PKG/no-go/go"
    (cd "$PKG/src" && run env PATH="$PKG/no-go:$PATH" packaging/build-macos-app.sh dist && [ "$status" -ne 0 ])
    [ "$(sha256sum < "$DIST/Vole-$VERSION-macos.zip")" = "$before" ]
    mkdir "$PKG/again"
    # Another person's umask must not show in the zip either.
    run bash -c 'umask 077; exec "$@"' _ "$PKG/src/packaging/build-macos-app.sh" "$PKG/again"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    after="$(sha256sum < "$PKG/again/Vole-$VERSION-macos.zip")"
    [ "$after" = "$before" ]
}

@test "everybody can read what the zip unpacks, the seal included, and only the owner can change it" {
    run python3 -c 'import sys, zipfile
for i in zipfile.ZipFile(sys.argv[1]).infolist():
    mode = i.external_attr >> 16 & 0o777
    if mode & 0o022 or mode & 0o444 != 0o444:
        print(oct(mode), i.filename)' "$DIST/Vole-$VERSION-macos.zip"
    [ "$status" -eq 0 ]
    [ -z "$output" ] || { echo "$output"; return 1; }
}

@test "a stale disk image stops a build that cannot replace it" {
    [[ "$(uname -s)" != Darwin ]] || skip "a Mac replaces the disk image"
    mkdir "$PKG/stale"
    echo old > "$PKG/stale/Vole-$VERSION-macos.dmg"
    run "$PKG/src/packaging/build-macos-app.sh" "$PKG/stale"
    [ "$status" -eq 1 ]
    [[ "$output" == *"from an earlier build on a Mac"* ]] || return 1
    [ "$(cat "$PKG/stale/Vole-$VERSION-macos.dmg")" = old ]
}

@test "the ad-hoc signer writes hashes that match the files" {
    run python3 "$PROJECT_ROOT/packaging/adhoc_sign_test.py"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
}
