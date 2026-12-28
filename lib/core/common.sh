#!/bin/bash
# Mole - Common Functions Library
# Main entry point that loads all core modules

set -euo pipefail

# Prevent multiple sourcing
if [[ -n "${MOLE_COMMON_LOADED:-}" ]]; then
    return 0
fi
readonly MOLE_COMMON_LOADED=1

# The command scripts can run without the `vole` router, so repeat its check:
# with HOME empty or /, ~/Library/Caches becomes the system's /Library/Caches.
if [[ "${HOME:-}" != /* || "$HOME" -ef / ]]; then
    printf '%s\n' 'HOME is not set to a home folder. Set HOME to your own home folder, then retry Vole.' >&2
    exit 1
fi

_mole_src="${BASH_SOURCE[0]}"
_mole_dir="${_mole_src%/*}"
[[ "$_mole_dir" == "$_mole_src" ]] && _mole_dir="."
_MOLE_CORE_DIR="$(cd "$_mole_dir" && pwd)"
unset _mole_src _mole_dir

# Load core modules
source "$_MOLE_CORE_DIR/base.sh"
prepare_mole_tmpdir > /dev/null
source "$_MOLE_CORE_DIR/log.sh"

source "$_MOLE_CORE_DIR/timeout.sh"
source "$_MOLE_CORE_DIR/timeouts.sh"
source "$_MOLE_CORE_DIR/file_ops.sh"
source "$_MOLE_CORE_DIR/help.sh"
source "$_MOLE_CORE_DIR/ui.sh"
source "$_MOLE_CORE_DIR/app_protection.sh"
source "$_MOLE_CORE_DIR/bundle_resolver.sh"
source "$_MOLE_CORE_DIR/pkg_receipts.sh"

# Load sudo management if available
if [[ -f "$_MOLE_CORE_DIR/sudo.sh" ]]; then
    source "$_MOLE_CORE_DIR/sudo.sh"
fi

# How to start this copy of Vole from a shell: plain `vole` when that command
# is this copy, otherwise its full path, quoted for pasting. Vole.app does not
# put `vole` on PATH, so a hint that just says `vole` could not be followed.
mole_cli_name() {
    local entry found
    entry="$(cd "$_MOLE_CORE_DIR/../.." && pwd)/vole"
    found=$(command -v vole 2> /dev/null || true)
    if [[ "$found" == /* && "$found" -ef "$entry" ]]; then
        printf 'vole\n'
    else
        printf '%q\n' "$entry"
    fi
}

# Normalize a path for comparisons while preserving root.
mole_normalize_path() {
    local path="$1"
    local normalized="${path%/}"
    [[ -n "$normalized" ]] && printf '%s\n' "$normalized" || printf '%s\n' "$path"
}

# Return a stable identity for an existing path. Prefer dev+inode so aliased
# paths on case-insensitive filesystems or symlinks collapse to one identity.
mole_path_identity() {
    local normalized="$1" fs_id="" _path_identity
    # Ordinary file paths already have their normalized spelling. Preserve the
    # original command substitution for trailing slashes and literal newlines.
    case "$normalized" in
        */ | *$'\n') normalized=$(mole_normalize_path "$normalized") ;;
    esac

    _path_identity="path:$normalized"
    if [[ -e "$normalized" || -L "$normalized" ]] && command -v stat > /dev/null 2>&1; then
        fs_id=$("$STAT_BSD" -L -f '%d:%i' "$normalized" 2> /dev/null) ||
            fs_id=$("$STAT_BSD" -f '%d:%i' "$normalized" 2> /dev/null || true)
        if [[ "$fs_id" =~ ^[0-9]+:[0-9]+$ ]]; then
            _path_identity="inode:$fs_id"
        fi
    fi
    if [[ -n "${2:-}" ]]; then
        printf -v "$2" '%s' "$_path_identity"
    else
        printf '%s\n' "$_path_identity"
    fi
}

mole_identity_in_list() {
    local needle="$1"
    shift

    local existing
    for existing in "$@"; do
        [[ "$existing" == "$needle" ]] && return 0
    done
    return 1
}

# Every docker command talks to the endpoint the current context or
# DOCKER_HOST names, which can be a remote engine over TCP or SSH. Mole reports
# and prunes this Mac only, so each Docker query asks first; `docker context
# inspect` reads local configuration and never dials the engine (#1922).
# Returns 0 for a local unix socket, 1 for docker missing or any other
# endpoint, 2 when the answer is unknown, and a signal status unchanged.
mole_docker_endpoint_is_local() {
    command -v docker > /dev/null 2>&1 || return 1
    # Asked on every call: a docker context use during the run must not leave
    # a later prune trusting an earlier local answer.
    local host="" rc=0
    host=$(run_with_timeout "$MOLE_TIMEOUT_SHORT_QUERY_SEC" docker context inspect --format '{{.Endpoints.docker.Host}}' 2> /dev/null) || rc=$?
    if [[ $rc -ne 0 ]]; then
        mole_rc_signal "$rc" && return "$rc"
        return 2
    fi
    [[ -n "$host" && "$host" != *$'\n'* ]] || return 2
    [[ "$host" == unix:///* ]] && return 0
    return 1
}

# Remove applications from Dock
remove_apps_from_dock() {
    if [[ $# -eq 0 ]]; then
        return 0
    fi

    local -a targets=()
    for arg in "$@"; do
        [[ -n "$arg" ]] && targets+=("$arg")
    done

    if [[ ${#targets[@]} -eq 0 ]]; then
        return 0
    fi

    # Use pure shell (PlistBuddy) to remove items from Dock
    # This avoids dependencies on Python 3 or osascript (AppleScript)
    local plist="$HOME/Library/Preferences/com.apple.dock.plist"
    [[ -f "$plist" ]] || return 0

    # PlistBuddy is at /usr/libexec/PlistBuddy on macOS
    [[ -x /usr/libexec/PlistBuddy ]] || return 0

    local changed=false
    for target in "${targets[@]}"; do
        local app_path="$target"
        local bundle_id=""
        local full_path=""

        if [[ "$target" == *"|"* ]]; then
            app_path="${target%%|*}"
            bundle_id="${target#*|}"
        fi

        if [[ "$app_path" =~ [[:cntrl:]] ]]; then
            debug_log "Skipping dock removal for path with control chars: $app_path"
            continue
        fi

        if [[ -e "$app_path" ]]; then
            if full_path=$(cd "$(dirname "$app_path")" 2> /dev/null && pwd); then
                full_path="$full_path/$(basename "$app_path")"
            else
                continue
            fi
        else
            case "$app_path" in
                ~/*) full_path="$HOME/${app_path#~/}" ;;
                /*) full_path="$app_path" ;;
                *) continue ;;
            esac
        fi

        [[ -z "$full_path" ]] && continue

        local encoded_path="${full_path// /%20}"
        local raw_path="$full_path"

        local dock_array
        for dock_array in persistent-apps persistent-others recent-apps; do
            local i=0
            while true; do
                local tile_type
                tile_type=$(/usr/libexec/PlistBuddy -c "Print :$dock_array:$i:tile-type" "$plist" 2> /dev/null || echo "")
                [[ -z "$tile_type" ]] && break

                local url dock_bundle_id
                url=$(/usr/libexec/PlistBuddy -c "Print :$dock_array:$i:tile-data:file-data:_CFURLString" "$plist" 2> /dev/null || echo "")
                dock_bundle_id=$(/usr/libexec/PlistBuddy -c "Print :$dock_array:$i:tile-data:bundle-identifier" "$plist" 2> /dev/null || echo "")

                if { [[ -n "$bundle_id" && "$dock_bundle_id" == "$bundle_id" ]] ||
                    [[ -n "$encoded_path" && "$url" == *"$encoded_path"* ]] ||
                    [[ -n "$raw_path" && "$url" == *"$raw_path"* ]]; }; then
                    if /usr/libexec/PlistBuddy -c "Delete :$dock_array:$i" "$plist" 2> /dev/null; then
                        changed=true
                        log_operation "${MOLE_CURRENT_COMMAND:-uninstall}" "REMOVED" "$full_path" "dock entry"
                        # After deletion, current index i now points to the next item.
                        continue
                    fi
                fi
                i=$((i + 1))
            done
        done
    done

    if [[ "$changed" == "true" ]]; then
        # Restart Dock to apply changes from the plist
        killall Dock 2> /dev/null || true
    fi
}
