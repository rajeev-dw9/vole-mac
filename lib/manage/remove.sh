#!/bin/bash
# Vole self-removal: Vole's own settings, cache and logs, its shell completion
# and a `vole` command-line link that points at this copy.
#
# Vole ships as an app bundle, so this command never deletes program files:
# it ends by telling the user to move Vole.app to the Trash. It touches only
# ~/.config/vole, ~/.cache/vole and ~/Library/Logs/vole, never the folders of
# a Mole install on the same Mac (~/.config/mole, ~/.cache/mole,
# ~/Library/Logs/mole), and it runs no package manager.

set -euo pipefail

if [[ -n "${MOLE_MANAGE_REMOVE_LOADED:-}" ]]; then
    return 0
fi
readonly MOLE_MANAGE_REMOVE_LOADED=1

# The entry script of the copy that is running.
_remove_own_entry() {
    local entry="${SCRIPT_PATH:-}"
    if [[ -z "$entry" && -n "${SCRIPT_DIR:-}" ]]; then
        entry="$SCRIPT_DIR/vole"
    fi
    [[ -n "$entry" && -f "$entry" ]] || return 1
    printf '%s\n' "$entry"
}

# A `vole` command-line link is Vole's own only when it is a symbolic link
# that resolves to the entry script of the running copy. A regular file, a
# link to some other copy, a dangling link or any other command named vole is
# never touched: a file name alone does not prove ownership.
_remove_is_own_link() {
    local candidate="$1" entry="$2"
    [[ -n "$candidate" && -n "$entry" ]] || return 1
    [[ -L "$candidate" && -f "$entry" ]] || return 1
    [[ "$candidate" -ef "$entry" ]]
}

# Print every command-line link that belongs to the running copy, one per line.
_remove_own_links() {
    local entry candidate found seen=$'\n'
    entry=$(_remove_own_entry) || return 0

    local -a candidates=()
    if [[ "${MOLE_TEST_MODE:-0}" == "1" ]]; then
        candidates=("$HOME/.local/bin/vole")
    else
        candidates=(
            "/usr/local/bin/vole"
            "$HOME/.local/bin/vole"
            "/opt/homebrew/bin/vole"
            "/opt/local/bin/vole"
        )
        found=$(command -v vole 2> /dev/null || true)
        if [[ "$found" == /* ]]; then
            candidates+=("$found")
        fi
    fi

    for candidate in "${candidates[@]}"; do
        case "$seen" in *$'\n'"$candidate"$'\n'*) continue ;; esac
        seen="${seen}${candidate}"$'\n'
        if _remove_is_own_link "$candidate" "$entry"; then
            printf '%s\n' "$candidate"
        fi
    done
}

# The app bundle the running copy lives in, or nothing for a source checkout.
_remove_app_bundle() {
    local dir="${SCRIPT_DIR:-}"
    case "$dir" in
        *.app/Contents/Resources | *.app/Contents/Resources/*)
            printf '%s\n' "${dir%%.app/Contents/Resources*}.app"
            ;;
    esac
}

# Move one of Vole's own folders into the user's Trash under a free name.
# Returns nonzero and leaves the folder in place when the move fails.
_remove_move_to_trash() {
    local source_dir="$1" trash_name="$2"
    local target="$HOME/.Trash/$trash_name"
    local n=1
    while [[ -e "$target" || -L "$target" ]]; do
        target="$HOME/.Trash/$trash_name-$n"
        n=$((n + 1))
    done
    mkdir -p "$HOME/.Trash" 2> /dev/null || return 1
    mv -f "$source_dir" "$target" 2> /dev/null
}

# Every removal performed by `vole remove` is a change to the Mac and has to
# leave one operations.log row (the logs themselves are kept).
_remove_log_removed() {
    local path="$1"
    local detail="${2:-}"
    if declare -f log_operation > /dev/null 2>&1; then
        log_operation "${MOLE_CURRENT_COMMAND:-remove}" "REMOVED" "$path" "$detail"
    fi
}

# Shell integration written by `vole completion`: one marker line in a shell rc
# file, and generated Fish completion files. Only these exact paths and this
# exact marker pattern (MOLE_COMPLETION_LINE_PATTERN, shared with
# bin/completion.sh) are touched; every other rc line is kept.

# Rc files that still carry a Vole completion entry.
_remove_completion_rc_files() {
    local candidate
    for candidate in \
        "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.bash_profile" \
        "$HOME/.config/fish/config.fish"; do
        [[ -e "$candidate" || -L "$candidate" ]] || continue
        local target
        target=$(mole_resolve_link_chain "$candidate") || continue
        [[ -f "$target" ]] || continue
        if grep -Eq "$MOLE_COMPLETION_LINE_PATTERN" "$target"; then
            printf '%s\n' "$candidate"
        fi
    done
}

_remove_completion_fish_files() {
    local candidate="$HOME/.config/fish/completions/vole.fish"
    [[ -e "$candidate" || -L "$candidate" ]] || return 0
    printf '%s\n' "$candidate"
}

# Remove only Vole's own completion entries. A symlinked rc file is rewritten
# through its target so the user's dotfile link survives, and the original mode
# is preserved. Returns nonzero when anything could not be cleaned.
_remove_completion_integration() {
    local rc_file target target_dir original_mode temp_file redirect_rc grep_rc check_rc helper_rc=0
    while IFS= read -r rc_file; do
        [[ -n "$rc_file" ]] || continue
        if ! target=$(mole_resolve_link_chain "$rc_file"); then
            log_warning "Could not resolve shell completion file: $rc_file"
            helper_rc=1
            continue
        fi
        original_mode=$("$STAT_BSD" -f '%Mp%Lp' "$target" 2> /dev/null || true)
        target_dir="${target%/*}"
        [[ "$target_dir" != "$target" ]] || target_dir="."
        # Beside the target so the final mv is a rename within one file system.
        temp_file=$(mktemp "${target_dir}/.vole-completion-clean.XXXXXX") || {
            log_warning "Could not prepare a temporary file to clean shell completion in $rc_file"
            helper_rc=1
            continue
        }
        redirect_rc=0
        grep_rc=0
        # Use >| because mktemp already created the file and noclobber may be set.
        # Redirecting the compound command keeps a redirect open failure distinct
        # from grep exiting 1 when no non-Vole lines remain.
        {
            grep -Ev "$MOLE_COMPLETION_LINE_PATTERN" "$target" || grep_rc=$?
        } >| "$temp_file" || redirect_rc=$?
        if [[ "$redirect_rc" -eq 0 && "$grep_rc" -eq 1 ]]; then
            check_rc=0
            grep -Eqv "$MOLE_COMPLETION_LINE_PATTERN" "$target" || check_rc=$?
            if [[ "$check_rc" -ne 1 ]]; then
                grep_rc=2
            fi
        fi
        if [[ "$redirect_rc" -ne 0 || "$grep_rc" -gt 1 ]]; then
            log_warning "Could not rewrite shell completion file: $rc_file"
            rm -f "$temp_file" || true # SAFE: exact mktemp-created scratch file
            helper_rc=1
            continue
        fi
        # The target is fully resolved, so renaming over it leaves every rc
        # symlink in the chain pointing at the same file. Resolving only one
        # link used to replace an intermediate link with a plain file.
        if ! mv -f "$temp_file" "$target"; then
            log_warning "Could not remove shell completion from $rc_file"
            rm -f "$temp_file" || true # SAFE: exact mktemp-created scratch file
            helper_rc=1
            continue
        fi
        if [[ -n "$original_mode" ]]; then
            chmod "$original_mode" "$target" 2> /dev/null || true
        fi
        _remove_log_removed "$rc_file" "shell completion"
        log_success "Removed shell completion from $rc_file"
    done < <(_remove_completion_rc_files)

    local fish_file
    while IFS= read -r fish_file; do
        [[ -n "$fish_file" ]] || continue
        if rm -f "$fish_file"; then # SAFE: exact Fish completion files written by vole completion
            _remove_log_removed "$fish_file" "fish completion"
            log_success "Removed Fish completions: $fish_file"
        else
            log_warning "Could not remove Fish completions: $fish_file"
            helper_rc=1
        fi
    done < <(_remove_completion_fish_files)

    return "$helper_rc"
}

# Remove flow: command-line link, shell completion, cache, settings and logs.
remove_mole() {
    local dry_run_mode="${1:-false}"

    # Fixed, reserved paths. Nothing here is derived from where the program
    # tree lives, so a copy run from an app bundle, a checkout or a shared
    # folder removes the same three folders and nothing else.
    local config_dir="${HOME%/}/.config/vole"
    local cache_dir="${HOME%/}/.cache/vole"
    local logs_dir="${HOME%/}/Library/Logs/vole"

    local -a own_links=()
    local own_link
    while IFS= read -r own_link; do
        [[ -n "$own_link" ]] || continue
        own_links+=("$own_link")
    done < <(_remove_own_links)
    local link_count=${#own_links[@]}

    local app_bundle
    app_bundle="$(_remove_app_bundle)"

    printf '\n'

    # Dry-run mode: show preview and exit without confirmation
    if [[ "$dry_run_mode" == "true" ]]; then
        echo -e "${YELLOW}${ICON_DRY_RUN} DRY RUN MODE${NC}, no files will be removed"
        echo ""
        echo -e "${YELLOW}Remove Vole${NC}, would delete the following:"
        if [[ ${link_count:-0} -gt 0 ]]; then
            for own_link in "${own_links[@]}"; do
                echo -e "  ${GRAY}${ICON_LIST} Would remove: ${own_link}${NC}"
            done
        fi
        local completion_rc
        while IFS= read -r completion_rc; do
            [[ -n "$completion_rc" ]] || continue
            echo -e "  ${GRAY}${ICON_LIST} Would remove: Vole shell completion from $completion_rc${NC}"
        done < <(_remove_completion_rc_files)
        local completion_fish
        while IFS= read -r completion_fish; do
            [[ -n "$completion_fish" ]] || continue
            echo -e "  ${GRAY}${ICON_LIST} Would remove: $completion_fish${NC}"
        done < <(_remove_completion_fish_files)
        [[ -d "$cache_dir" ]] && echo -e "  ${GRAY}${ICON_LIST} Would remove: $cache_dir${NC}"
        [[ -d "$config_dir" ]] && echo -e "  ${GRAY}${ICON_LIST} Would move to Trash: $config_dir${NC}"
        [[ -d "$logs_dir" ]] && echo -e "  ${GRAY}${ICON_LIST} Would move to Trash: $logs_dir${NC}"
        if [[ -n "$app_bundle" ]]; then
            echo "  ${ICON_LIST} $app_bundle (kept, move it to the Trash yourself)"
        fi

        printf '\n%s\n\n' "${GREEN}${ICON_SUCCESS}${NC} Dry run complete, no changes made"
        exit 0
    fi

    echo -e "${YELLOW}Remove Vole${NC}, will delete the following:"
    for own_link in ${own_links[@]+"${own_links[@]}"}; do
        echo "  ${ICON_LIST} $own_link"
    done
    local completion_rc
    while IFS= read -r completion_rc; do
        [[ -n "$completion_rc" ]] || continue
        echo "  ${ICON_LIST} Vole shell completion in $completion_rc"
    done < <(_remove_completion_rc_files)
    local completion_fish
    while IFS= read -r completion_fish; do
        [[ -n "$completion_fish" ]] || continue
        echo "  ${ICON_LIST} $completion_fish"
    done < <(_remove_completion_fish_files)
    echo "  ${ICON_LIST} ~/.cache/vole"
    echo "  ${ICON_LIST} ~/.config/vole (to Trash)"
    echo "  ${ICON_LIST} ~/Library/Logs/vole (to Trash)"
    if [[ -n "$app_bundle" ]]; then
        echo "  ${ICON_LIST} $app_bundle (kept, move it to the Trash yourself)"
    fi
    # A read from a non-terminal fails and becomes an empty key, which the
    # case below treats as Enter: a script or background runner could confirm
    # removal without user consent. Only a real terminal may answer; tests
    # opt in through MOLE_TEST_MODE and drive the prompt explicitly.
    if [[ ! -t 0 && "${MOLE_TEST_MODE:-0}" != "1" ]]; then
        echo ""
        log_error "Removal confirmation needs an interactive terminal; Vole was not removed."
        log_info "Run $(mole_cli_name) remove from an interactive terminal, or use $(mole_cli_name) remove --dry-run to preview"
        exit 1
    fi

    echo -ne "${PURPLE}${ICON_ARROW}${NC} Press ${GREEN}Enter${NC} to confirm, ${GRAY}ESC${NC} to cancel: "

    drain_pending_input # Clean up any pending input before confirmation
    local key="" key_rc=0
    IFS= read -r -s -n1 key || key_rc=$?
    if [[ $key_rc -ne 0 ]]; then
        # Test fixtures drive the prompt through a pipe and may have
        # already consumed it; production only reaches here on a real
        # terminal, where EOF is not consent.
        if [[ "${MOLE_TEST_MODE:-0}" == "1" ]]; then
            key=""
        else
            echo ""
            log_error "Could not read the removal confirmation; Vole was not removed."
            log_info "Run $(mole_cli_name) remove from an interactive terminal; nothing was changed"
            exit 1
        fi
    fi
    drain_pending_input # Clean up any escape sequence remnants
    case "$key" in
        $'\e')
            exit 0
            ;;
        "" | $'\n' | $'\r')
            printf "\r\033[K" # Clear the prompt line
            ;;
        *)
            exit 0
            ;;
    esac

    local has_error=false
    # Recheck after confirmation in case a link changed while the prompt waited.
    # Check every link before removing any: one own link may point at another,
    # and removing that one first would leave the first unrecognized.
    local own_entry=""
    own_entry=$(_remove_own_entry) || own_entry=""
    local -a verified_links=()
    for own_link in ${own_links[@]+"${own_links[@]}"}; do
        if _remove_is_own_link "$own_link" "$own_entry"; then
            verified_links+=("$own_link")
        elif [[ -e "$own_link" || -L "$own_link" ]]; then
            log_warning "Left $own_link in place: it changed while waiting"
            has_error=true
        fi
    done
    for own_link in ${verified_links[@]+"${verified_links[@]}"}; do
        [[ -L "$own_link" ]] || continue
        if [[ ! -w "$(dirname "$own_link")" ]]; then
            if [[ "${MOLE_TEST_MODE:-0}" == "1" || "${MOLE_TEST_NO_AUTH:-0}" == "1" ]]; then
                log_warning "Could not remove $own_link: admin access is unavailable in test mode"
                has_error=true
            elif ! sudo rm -f "$own_link"; then
                log_warning "Could not remove $own_link"
                has_error=true
            else
                _remove_log_removed "$own_link" "command-line link"
            fi
        elif ! rm -f "$own_link"; then
            log_warning "Could not remove $own_link"
            has_error=true
        else
            _remove_log_removed "$own_link" "command-line link"
        fi
    done
    # Shell completion is installed outside the config folder, so removing the
    # link alone hides it rather than taking it out.
    if ! _remove_completion_integration; then
        has_error=true
    fi
    if [[ -d "$cache_dir" ]]; then
        if ! rm -rf "$cache_dir"; then # SAFE: hardcoded Vole-owned dir, -d guarded
            log_warning "Could not remove $cache_dir"
            has_error=true
        else
            _remove_log_removed "$cache_dir" "cache"
        fi
    fi
    # The config dir holds user-authored state (whitelist, purge config), which
    # is the one thing here that cannot be rebuilt. Move it to Trash so it
    # stays recoverable (#1346); the cache is rebuildable and stays a permanent
    # removal. On failure leave it in place rather than falling back to
    # deletion.
    if [[ -d "$config_dir" ]]; then
        if _remove_move_to_trash "$config_dir" "vole-config"; then
            _remove_log_removed "$config_dir" "settings, moved to Trash"
        else
            has_error=true
            log_warning "Could not move $config_dir to Trash; left in place"
        fi
    fi
    # The logs go last and to the Trash, not to deletion: operations.log and
    # deletions.log are the only record of what Vole removed. Nothing below
    # this point may write a log line, or the folder would be created again.
    local logs_failed=false
    if [[ -d "$logs_dir" ]]; then
        if ! _remove_move_to_trash "$logs_dir" "vole-logs"; then
            has_error=true
            logs_failed=true
        fi
    fi

    if [[ "$logs_failed" == "true" ]]; then
        printf '%s\n' "${YELLOW}Could not move $logs_dir to Trash; left in place${NC}"
    fi
    local final_message
    if [[ "$has_error" == "true" ]]; then
        final_message="${YELLOW}${ICON_ERROR} Vole's files were removed with some errors.${NC}"
    else
        final_message="${GREEN}${ICON_SUCCESS} Vole's settings, cache and logs were removed.${NC}"
    fi
    printf '\n%s\n' "$final_message"
    if [[ -n "$app_bundle" ]]; then
        printf '%s\n\n' "To finish, quit Vole and move $app_bundle to the Trash."
    else
        printf '%s\n\n' "To finish, quit Vole and move Vole.app to the Trash."
    fi

    if [[ "$has_error" == "true" ]]; then
        exit 1
    fi
    exit 0
}
