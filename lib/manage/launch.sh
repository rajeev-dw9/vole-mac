#!/bin/bash
# Vole command launcher and the router's banner, version and help text.
#
# This file holds what Vole keeps from upstream's lib/manage/update.sh, which
# also carried Mole's self-update, its update notice and its Homebrew plumbing.
# Vole never updates itself and never contacts the upstream project, so only
# the interactive launcher and the text helpers remain.
#
# VERSION and its companions live in `vole`; these functions read it at call time, so this file
# must be sourced after it is set.

set -euo pipefail

# The `vole` router assigns these before sourcing this file, so the linter
# cannot see the assignments from here; declare them as inherited values.
: "${VERSION:=}"
: "${VERSION_NAME:=}"
: "${ENGINE_BASE:=}"

if [[ -n "${MOLE_MANAGE_LAUNCH_LOADED:-}" ]]; then
    return 0
fi
readonly MOLE_MANAGE_LAUNCH_LOADED=1

# Interactive launcher. Keep exec semantics for automation, JSON, help and
# redirected output. Vole has no update check, so nothing here uses the network.
run_mole_command() {
    local arg rc=0
    if [[ ! -t 0 || ! -t 1 || ! -t 2 ]]; then
        exec "$@"
    fi
    for arg in "$@"; do
        case "$arg" in
            --) break ;;
            --json | -json | --json=* | -json=* | --ndjson | --watch | -watch | --watch=* | -watch=* | --help | -h | --version | -V | --list | --list=*) exec "$@" ;;
        esac
    done
    # OSC 7501 (#2072): name Vole to the terminal for the whole interactive run.
    # A terminal drops a working record when the process exits, so no clear;
    # clean then reports its own finer states.
    mole_report_program_status working
    # Without perl, or with a target bash cannot launch (missing, not
    # executable, or a #! line naming a missing interpreter), run the plain
    # exec: bash then prints its own error and returns its own status, exactly
    # as a redirected run does.
    [[ -x /usr/bin/perl && -f "$1" && -x "$1" ]] || exec "$@"
    local shebang=""
    { IFS= read -r shebang < "$1"; } 2> /dev/null || true
    if [[ "$shebang" == '#!'* ]]; then
        shebang=${shebang#'#!'}
        shebang=${shebang# }
        shebang=${shebang%% *}
        [[ -x "$shebang" ]] || exec "$@"
    fi
    local command_pid="" pending_signal="" command_ready=false interrupted=0 signal_generation=0 observed_generation=0
    # Install handlers before launch, but forward only after Perl restores the
    # signal disposition that Bash disables for asynchronous jobs.
    _mole_forward_pending_signal() {
        [[ "$command_ready" == "true" && -n "$command_pid" && -n "$pending_signal" ]] || return 0
        local queued_signal
        queued_signal="$pending_signal" pending_signal=""
        kill -"$queued_signal" "$command_pid" 2> /dev/null || true
    }
    # Terminal Ctrl-C and nested shell traps can deliver a signal repeatedly.
    # Child handlers must tolerate repeats while completing their cleanup.
    trap 'signal_generation=$((signal_generation + 1)); [[ "$interrupted" -ne 0 ]] || interrupted=129; pending_signal=HUP; _mole_forward_pending_signal' HUP
    trap 'signal_generation=$((signal_generation + 1)); [[ "$interrupted" -ne 0 ]] || interrupted=130; pending_signal=INT; _mole_forward_pending_signal' INT
    trap 'signal_generation=$((signal_generation + 1)); [[ "$interrupted" -ne 0 ]] || interrupted=143; pending_signal=TERM; _mole_forward_pending_signal' TERM
    trap 'signal_generation=$((signal_generation + 1)); command_ready=true; _mole_forward_pending_signal' USR1
    if [[ "$interrupted" -ne 0 ]]; then
        trap - HUP INT TERM USR1
        exit "$interrupted"
    fi
    # Bash ignores SIGINT in asynchronous jobs. Restore the normal disposition
    # and unblock TERM inherited from terminal daemons before exec: otherwise
    # uninstall waits forever for a spinner that cannot receive its stop signal.
    # The checks above leave no known reason for the exec to fail; if one
    # appears anyway the cause is reported and the status is 1, like the plain
    # exec.
    # Bash prints a signalled background child ("Killed: 9 ... perl ...") from
    # whichever command finishes first after the child dies. The launcher is
    # that child when its command kills itself or crashes, so nothing between
    # the launch and the end of the wait may write the shell's own stderr to
    # the terminal. The command keeps the real stderr through fd 9.
    exec 9>&2
    {
        /usr/bin/perl -MPOSIX -e '$SIG{INT}="DEFAULT"; $SIG{QUIT}="DEFAULT"; POSIX::sigprocmask(POSIX::SIG_UNBLOCK(), POSIX::SigSet->new(POSIX::SIGTERM())) or die "Cannot unblock SIGTERM: $!\n"; kill "USR1", getppid(); exec {$ARGV[0]} @ARGV; warn "$ARGV[0]: $!\n"; exit 1' "$@" <&0 2>&9 9>&- &
        command_pid=$!
        _mole_forward_pending_signal
        # Bash 3.2 can discard INT inside a USR1 trap entered from wait. Settle
        # the launcher's one readiness notification before using that builtin.
        # A launcher that exits before notifying must still reach status collection.
        {
            while [[ "$command_ready" != "true" ]] && kill -0 "$command_pid" 2> /dev/null; do
                sleep 0.01 || true
            done
        } 2> /dev/null
        # wait returns early for a trapped signal. Retry only when this wait was
        # interrupted, retaining the first cancellation status through child cleanup.
        # Its stderr is dropped because bash reports a child killed by a signal
        # (SIGKILL, a crash) with a job-status line that quotes the perl one-liner;
        # the exit status is unaffected. The redirect sits on a group, not on the
        # wait builtin: on bash 3.2 a TERM or HUP trap followed within a fraction
        # of a millisecond by INT can leave a redirected wait looping at full CPU.
        while true; do
            observed_generation=$signal_generation
            rc=0
            { wait "$command_pid"; } 2> /dev/null || rc=$?
            [[ "$observed_generation" -eq "$signal_generation" ]] && break
        done
    } 2> /dev/null
    exec 9>&-
    [[ "$interrupted" -eq 0 ]] || rc=$interrupted
    trap - HUP INT TERM USR1
    exit "$rc"
}

# UI helpers
show_brand_banner() {
    cat << EOF
${GREEN}__     __    _      ${NC}
${GREEN}\ \   / /__ | | ___ ${NC}
${GREEN} \ \ / / _ \| |/ _ \\${NC}
${GREEN}  \ V / (_) | |  __/${NC}
${GREEN}   \_/ \___/|_|\___|${NC}  ${GREEN}${MOLE_TAGLINE}${NC}

EOF
}

show_version() {
    local os_ver
    if command -v sw_vers > /dev/null; then
        os_ver=$(sw_vers -productVersion)
    else
        os_ver="Unknown"
    fi

    local arch
    arch=$(uname -m)

    local kernel
    kernel=$(uname -r)

    # Only the first line is the overall state. A custom configuration goes on
    # to list one enabled or disabled line per protection.
    local sip_status="Unknown" sip_line=""
    if command -v csrutil > /dev/null; then
        sip_line=$(csrutil status 2> /dev/null | grep '^System Integrity Protection status:' | head -1) || true
        case "$sip_line" in
            *"Custom Configuration"*) sip_status="Custom" ;;
            *": enabled"*) sip_status="Enabled" ;;
            *": disabled"*) sip_status="Disabled" ;;
        esac
    fi

    local disk_free
    disk_free=$(get_free_space)

    # Vole ships inside Vole.app and runs from the bundle; anything else is a
    # source checkout or a hand-made copy.
    local install_method="Manual"
    case "${SCRIPT_DIR:-}" in
        *.app/Contents/Resources | *.app/Contents/Resources/*) install_method="App bundle" ;;
    esac

    # A reader like `vole --version | head -1` closes the pipe after the first
    # line; the remaining writes then fail with SIGPIPE and bash prints a
    # "write error: Broken pipe" the user never asked for. A closed reader
    # means "stop", so stop quietly.
    printf '\nVole version %s%s\n' "$VERSION" "${VERSION_NAME:+ ($VERSION_NAME)}" 2> /dev/null || return 0
    printf 'Engine: based on %s for macOS\n' "$ENGINE_BASE" 2> /dev/null || return 0
    printf 'macOS: %s\n' "$os_ver" 2> /dev/null || return 0
    printf 'Architecture: %s\n' "$arch" 2> /dev/null || return 0
    printf 'Kernel: %s\n' "$kernel" 2> /dev/null || return 0
    printf 'SIP: %s\n' "$sip_status" 2> /dev/null || return 0
    printf 'Disk Free: %s\n' "$disk_free" 2> /dev/null || return 0
    printf 'Install: %s\n' "$install_method" 2> /dev/null || return 0
    printf 'Shell: %s\n\n' "${SHELL:-Unknown}" 2> /dev/null || return 0
}

show_help() {
    show_brand_banner
    echo
    printf "%s%s%s\n" "$BLUE" "COMMANDS" "$NC"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole" "$NC" "Main menu"
    for entry in "${MOLE_COMMANDS[@]}"; do
        local name="${entry%%:*}"
        local desc="${entry#*:}"
        local display="vole $name"
        [[ "$name" == "help" ]] && display="vole --help"
        [[ "$name" == "version" ]] && display="vole --version"
        printf "  %s%-30s%s %s\n" "$GREEN" "$display" "$NC" "$desc"
    done
    echo
    printf "  %s%-30s%s %s\n" "$GREEN" "vole clean --dry-run" "$NC" "Preview cleanup"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole clean --whitelist" "$NC" "Manage protected caches"

    printf "  %s%-30s%s %s\n" "$GREEN" "vole optimize --dry-run" "$NC" "Preview optimization"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole optimize --whitelist" "$NC" "Manage protected items"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole uninstall --dry-run" "$NC" "Preview app uninstall"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole history --json" "$NC" "Export cleanup history"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole purge --dry-run" "$NC" "Preview project purge"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole installer --dry-run" "$NC" "Preview installer cleanup"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole slim --dry-run" "$NC" "Preview Intel code removal"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole touchid enable --dry-run" "$NC" "Preview Touch ID setup"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole completion --dry-run" "$NC" "Preview shell completion edits"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole purge --paths" "$NC" "Configure scan directories"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole analyze /Volumes" "$NC" "Analyze external drives only"
    printf "  %s%-30s%s %s\n" "$GREEN" "vole remove --dry-run" "$NC" "Preview Vole removal"
    echo
    printf "%s%s%s\n" "$BLUE" "OPTIONS" "$NC"
    printf "  %s%-30s%s %s\n" "$GREEN" "--debug" "$NC" "Show detailed operation logs"
    echo
}
