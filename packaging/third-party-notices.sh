#!/bin/bash
# Vole for macOS - collect the licence texts of the Go code in the programs.
#
#   packaging/third-party-notices.sh OUTPUT_FILE
#
# The programs in Vole.app contain the Go runtime and Go modules under the MIT,
# BSD and Apache licences, which ask for their notices to go with the programs.
# The module list comes from the build itself, so it cannot go stale. Fails if a
# module has no licence file.

set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="${1:?usage: third-party-notices.sh OUTPUT_FILE}"

fail() {
    echo "third-party-notices: $1" >&2
    exit 1
}

# "path version folder" of each module linked into a shipped program.
list_modules() {
    local arch
    for arch in amd64 arm64; do
        (cd "$root" && CGO_ENABLED=0 GOOS=darwin GOARCH="$arch" \
            go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' \
            ./cmd/analyze ./cmd/status ./cmd/voleapp) || return 1
    done
}

# Prints each licence file of a folder; nonzero if there is none.
print_licences() {
    local dir="$1" file found=1
    for file in "$dir"/LICENSE* "$dir"/LICENCE* "$dir"/COPYING* "$dir"/NOTICE*; do
        [[ -f "$file" ]] || continue
        found=0
        printf '\n### %s\n\n' "$(basename "$file")"
        # Indented four spaces, which Markdown shows exactly as written.
        tr -d '\r' < "$file" | sed -e 's/^\(.\)/    \1/'
    done
    return "$found"
}

modules="$(list_modules)" || fail "go list failed."
modules="$(LC_ALL=C sort -u <<< "$modules")"
[[ -n "$modules" ]] || fail "go list named no modules."

{
    printf '# Third-party notices\n\n'
    printf 'The programs in Vole.app contain the software below, each under its own licence.\n'
    printf 'Vole itself, and the Mole CLI it is a fork of, are covered by LICENSE and NOTICE.\n'
    printf '\n## The Go runtime and standard library\n'
    print_licences "$(go env GOROOT)" || fail "no licence file for Go itself."
    while read -r path version dir; do
        printf '\n## %s %s\n' "$path" "$version"
        print_licences "$dir" || fail "$path $version has no licence file."
    done <<< "$modules"
} > "$dest"
