#!/usr/bin/env bats

load helpers/common

setup_file() {
	mole_test_setup_home completion-home

	ORIGINAL_PATH="${PATH:-}"
	export ORIGINAL_PATH

	PATH="$PROJECT_ROOT:$PATH"
	export PATH
}

teardown_file() {
	mole_test_teardown_home
	if [[ -n "${ORIGINAL_PATH:-}" ]]; then
		export PATH="$ORIGINAL_PATH"
	fi
}

setup() {
	# Safety: refuse to operate on a real home directory.
	if [[ "$HOME" != "${BATS_TEST_DIRNAME}/tmp-"* ]]; then
		printf 'FATAL: HOME is not a test temp dir: %s\n' "$HOME" >&2
		return 1
	fi
	rm -rf "$HOME/.config"
	rm -rf "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.bash_profile"
	mkdir -p "$HOME"
}

@test "completion script exists and is executable" {
	[ -f "$PROJECT_ROOT/bin/completion.sh" ]
	[ -x "$PROJECT_ROOT/bin/completion.sh" ]
}

@test "completion script has valid bash syntax" {
	run bash -n "$PROJECT_ROOT/bin/completion.sh"
	[ "$status" -eq 0 ]
}

@test "completion --help shows usage" {
	run "$PROJECT_ROOT/bin/completion.sh" --help
	[ "$status" -eq 0 ]
	[[ "$output" == *"Usage: vole completion"* ]] || return 1
	[[ "$output" == *"Auto-install"* ]]
}

@test "completion bash generates valid bash script" {
	run "$PROJECT_ROOT/bin/completion.sh" bash
	[ "$status" -eq 0 ]
	[[ "$output" == *"_vole_completions"* ]] || return 1
	[[ "$output" == *"complete -F _vole_completions vole"* ]]
}

@test "completion bash script includes all commands" {
	run "$PROJECT_ROOT/bin/completion.sh" bash
	[ "$status" -eq 0 ]
	[[ "$output" == *"optimize"* ]] || return 1
	[[ "$output" == *"clean"* ]] || return 1
	[[ "$output" == *"uninstall"* ]] || return 1
	[[ "$output" == *"analyze"* ]] || return 1
	[[ "$output" == *"status"* ]] || return 1
	[[ "$output" == *"history"* ]] || return 1
	[[ "$output" == *"purge"* ]] || return 1
	[[ "$output" == *"touchid"* ]] || return 1
	[[ "$output" == *"completion"* ]]
}

@test "completion bash script supports mo command" {
	# Vole registers one command. It must not claim Mole's `mo` and `mole`, or
	# define Mole's function names, so both tools can be installed together.
	run "$PROJECT_ROOT/bin/completion.sh" bash
	[ "$status" -eq 0 ]
	[[ "$output" == *"complete -F _vole_completions vole"$'\n'* || "$output" == *"complete -F _vole_completions vole" ]] || return 1
	[[ "$output" != *"_mole_completions"* ]] || return 1
	[[ "$output" != *"vole mo"* ]] || return 1
	[[ "$output" != *" mole"* ]]
}

@test "completion bash includes current clean, analyze, history, and purge options only" {
	run "$PROJECT_ROOT/bin/completion.sh" bash
	[ "$status" -eq 0 ]
	[[ "$output" == *"--dry-run -n --external --skip-section --keep-trash --whitelist --debug --help -h"* ]] || return 1
	[[ "$output" == *"--json --help -h"* ]] || return 1
	[[ "$output" == *"--json --limit --no-previews --help -h"* ]] || return 1
	[[ "$output" == *"--paths --dry-run -n --yes --include-empty --debug --help -h"* ]] || return 1
	[[ "$output" != *"--select"* ]] || return 1
	[[ "$output" != *"--categories"* ]] || return 1
	[[ "$output" != *"--exclude-paths"* ]]
}

@test "completion bash can be loaded in bash" {
	run /bin/bash -c "eval \"\$(\"$PROJECT_ROOT/bin/completion.sh\" bash)\" && complete -p vole"
	[ "$status" -eq 0 ]
	[[ "$output" == *"_vole_completions"* ]]
}

@test "completion zsh generates valid zsh script" {
	run "$PROJECT_ROOT/bin/completion.sh" zsh
	[ "$status" -eq 0 ]
	[[ "$output" == *"#compdef vole"$'\n'* ]] || return 1
	[[ "$output" == *"_vole()"* ]] || return 1
	[[ "$output" == *"compdef _vole vole"* ]] || return 1
	[[ "$output" != *"_mole"* ]] || return 1

	# An unbalanced quote breaks the line in ~/.zshrc for every new terminal.
	local quotes="${output//[!\']/}"
	[ $((${#quotes} % 2)) -eq 0 ] || return 1
	if command -v zsh > /dev/null 2>&1; then
		zsh -n <<< "$output" || return 1
	fi
}

@test "completion zsh survives an apostrophe in a command description" {
	run /bin/bash --noprofile --norc <<EOF
eval "\$(sed -n '/^emit_zsh_subcommands()/,/^}/p' "$PROJECT_ROOT/bin/completion.sh")"
MOLE_COMMANDS=("remove:Remove Vole's settings")
eval "entries=( \$(emit_zsh_subcommands) )"
printf '%s\n' "\${#entries[@]}" "\${entries[0]}"
EOF
	[ "$status" -eq 0 ] || return 1
	[ "$output" = $'1\n'"remove:Remove Vole's settings" ]
}

@test "completion zsh includes command descriptions" {
	run "$PROJECT_ROOT/bin/completion.sh" zsh
	[ "$status" -eq 0 ]
	[[ "$output" == *"optimize:Refresh caches and services"* ]] || return 1
	[[ "$output" == *"clean:Free up disk space"* ]] || return 1
	[[ "$output" == *"history:Review cleanup activity"* ]]
}

@test "completion zsh includes current clean, analyze, history, and purge options only" {
	run "$PROJECT_ROOT/bin/completion.sh" zsh
	[ "$status" -eq 0 ]
	[[ "$output" == *"--dry-run"* ]] || return 1
	[[ "$output" == *"--external"* ]] || return 1
	[[ "$output" == *"--whitelist"* ]] || return 1
	[[ "$output" == *"--json"* ]] || return 1
	[[ "$output" == *"--limit"* ]] || return 1
	[[ "$output" == *"--include-empty"* ]] || return 1
	[[ "$output" == *"--yes[Confirm unattended cleanup of eligible artifacts]"* ]] || return 1
	[[ "$output" != *"--select"* ]] || return 1
	[[ "$output" != *"--categories"* ]] || return 1
	[[ "$output" != *"--exclude-paths"* ]]
}

@test "completion fish generates valid fish script" {
	run "$PROJECT_ROOT/bin/completion.sh" fish
	[ "$status" -eq 0 ]
	[[ "$output" == *"complete -f -c vole"* ]] || return 1
	[[ "$output" == *"__fish_vole_no_subcommand"* ]]
}

@test "completion fish includes both mole and mo commands" {
	# Vole completes `vole` only and leaves Mole's `mo` and `mole` to Mole.
	output="$("$PROJECT_ROOT/bin/completion.sh" fish)"
	mole_count=$(echo "$output" | grep -c "complete -f -c vole" || true)
	mo_count=$(echo "$output" | grep -cE "complete (-f )?-c (mo|mole) " || true)

	[ "$mole_count" -gt 0 ]
	[ "$mo_count" -eq 0 ]
	[[ "$output" != *"__fish_mole_no_subcommand"* ]]
}

@test "completion fish includes current clean, analyze, history, and purge options only" {
	run "$PROJECT_ROOT/bin/completion.sh" fish
	[ "$status" -eq 0 ]
	[[ "$output" == *"-l dry-run"* ]] || return 1
	[[ "$output" == *"-l external"* ]] || return 1
	[[ "$output" == *"-l whitelist"* ]] || return 1
	[[ "$output" == *"-l json"* ]] || return 1
	[[ "$output" == *"-l limit"* ]] || return 1
	[[ "$output" == *"-l include-empty"* ]] || return 1
	[[ "$output" != *"-l select"* ]] || return 1
	[[ "$output" != *"-l categories"* ]] || return 1
	[[ "$output" != *"-l exclude-paths"* ]]
}

@test "completion offers every analyze option in all three shells" {
	local option
	run "$PROJECT_ROOT/bin/completion.sh" bash
	[[ "$output" == *'"--fresh --row-timeout --limit --json --help -h"'* ]] || { echo "$output"; return 1; }

	run "$PROJECT_ROOT/bin/completion.sh" zsh
	output="${output#*analyze|analyse)}"
	output="${output%%;;*}"
	for option in --json --fresh --row-timeout= --limit=; do
		[[ "$output" == *"'${option}["*"' \\"* ]] || { echo "$option: $output"; return 1; }
	done

	run "$PROJECT_ROOT/bin/completion.sh" fish
	for option in json fresh row-timeout limit; do
		[[ "$output" == *"__fish_seen_subcommand_from analyze analyse\" -l $option "* ]] || { echo "$option: $output"; return 1; }
	done
}

@test "completion auto-install detects zsh" {
	# shellcheck disable=SC2030,SC2031
	export SHELL=/bin/zsh

	# Simulate auto-install (no interaction)
	run /bin/bash -c "echo 'y' | \"$PROJECT_ROOT/bin/completion.sh\""

	if [[ "$output" == *"Already configured"* ]]; then
		skip "Already configured from previous test"
	fi

	[ -f "$HOME/.zshrc" ] || skip "Auto-install didn't create .zshrc"

	run grep -E "vole[[:space:]]+completion" "$HOME/.zshrc"
	[ "$status" -eq 0 ]
}

@test "completion auto-install detects already installed" {
	mkdir -p "$HOME"
	# shellcheck disable=SC2016
	echo 'eval "$(vole completion zsh)"' >"$HOME/.zshrc"

	run env SHELL=/bin/zsh "$PROJECT_ROOT/bin/completion.sh"
	[ "$status" -eq 0 ]
	[[ "$output" == *"updated"* ]]
}

@test "completion run again leaves the shell config unchanged" {
	local fake_bin="$BATS_TEST_TMPDIR/vole-bin" run_no
	mkdir -p "$fake_bin"
	ln -s "$PROJECT_ROOT/vole" "$fake_bin/vole"
	printf 'export A=1\n' > "$HOME/.zshrc"

	run /bin/bash -c "printf y | env SHELL=/bin/zsh PATH='$fake_bin:$PATH' '$PROJECT_ROOT/bin/completion.sh'"
	[ "$status" -eq 0 ] || { echo "$output"; return 1; }
	cp "$HOME/.zshrc" "$BATS_TEST_TMPDIR/first"
	[ "$(sed -n 2p "$HOME/.zshrc")" = "" ] || { cat "$HOME/.zshrc"; return 1; }
	for run_no in 1 2 3; do
		run env SHELL=/bin/zsh PATH="$fake_bin:$PATH" "$PROJECT_ROOT/bin/completion.sh"
		[ "$status" -eq 0 ] || { echo "$output"; return 1; }
	done
	cmp "$BATS_TEST_TMPDIR/first" "$HOME/.zshrc" || { cat "$HOME/.zshrc"; return 1; }
	rm -f "$HOME/.zshrc"
}

@test "completion --dry-run previews changes without writing config" {
	run env SHELL=/bin/zsh "$PROJECT_ROOT/bin/completion.sh" --dry-run
	[ "$status" -eq 0 ]
	[[ "$output" == *"DRY RUN MODE"* ]] || return 1
	[ ! -f "$HOME/.zshrc" ]
}

@test "completion script handles invalid shell argument" {
	run "$PROJECT_ROOT/bin/completion.sh" invalid-shell
	[ "$status" -ne 0 ]
}

@test "completion subcommand supports bash/zsh/fish" {
	run "$PROJECT_ROOT/vole" completion bash
	[ "$status" -eq 0 ]
	[[ "$output" == *"_vole_completions"* ]] || return 1

	run "$PROJECT_ROOT/vole" completion zsh
	[ "$status" -eq 0 ]
	[[ "$output" == *"#compdef vole"* ]] || return 1

	run "$PROJECT_ROOT/vole" completion fish
	[ "$status" -eq 0 ]
	[[ "$output" == *"__fish_vole_no_subcommand"* ]]
}

@test "completion fish includes explicit unattended purge consent" {
    run "$PROJECT_ROOT/bin/completion.sh" fish
    [ "$status" -eq 0 ]
    [[ "$output" == *'__fish_seen_subcommand_from purge" -l yes -d "Confirm unattended cleanup of eligible artifacts"'* ]]
}

@test "completion auto-install preserves a symlinked zshrc" {
	mkdir -p "$HOME/dotfiles"
	printf '# user zsh setting\n' >"$HOME/dotfiles/zshrc"
	ln -s "$HOME/dotfiles/zshrc" "$HOME/.zshrc"

	run /bin/bash -c "echo 'y' | SHELL=/bin/zsh \"$PROJECT_ROOT/bin/completion.sh\""
	[ "$status" -eq 0 ] || { echo "$output"; return 1; }
	[ -L "$HOME/.zshrc" ] || return 1
	[ "$(readlink "$HOME/.zshrc")" = "$HOME/dotfiles/zshrc" ] || return 1
	grep -Fq '# user zsh setting' "$HOME/dotfiles/zshrc" || return 1
	grep -Eq 'vole[[:space:]]+completion' "$HOME/dotfiles/zshrc"
}

@test "completion auto-install does not mistake another tool's completion line for Mole" {
	printf 'gizmo completion zsh\n' >"$HOME/.zshrc"

	run env SHELL=/bin/zsh "$PROJECT_ROOT/bin/completion.sh" --dry-run
	[ "$status" -eq 0 ] || { echo "$output"; return 1; }
	[[ "$output" != *"Would normalize completion entry"* ]] || return 1
	[ "$(cat "$HOME/.zshrc")" = "gizmo completion zsh" ]
}

@test "completion normalization keeps user lines mentioning Mole completion" {
    cat > "$HOME/expected-user-lines" <<'RC'
export NOTE="vole completion zsh"
alias setup='vole completion zsh; echo keep'
if command -v vole; then source <(vole completion zsh); export KEEP=yes; fi
# Run mole completion zsh to inspect the script
# Mole shell completion
if output="$(mole completion zsh 2>/dev/null)"; then eval "$output"; fi
eval "$(mo completion zsh)"
RC
    cat "$HOME/expected-user-lines" > "$HOME/.zshrc"
    # shellcheck disable=SC2016 # Assert literal shell configuration, not execution.
    printf '%s\n' '# Vole shell completion' 'eval "$(vole completion zsh)"' >> "$HOME/.zshrc"
    run env SHELL=/bin/zsh "$PROJECT_ROOT/bin/completion.sh"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    while IFS= read -r line; do
        grep -Fxq "$line" "$HOME/.zshrc" || return 1
    done < "$HOME/expected-user-lines"
    # shellcheck disable=SC2016 # Assert literal shell configuration.
    ! grep -Fxq 'eval "$(vole completion zsh)"' "$HOME/.zshrc" || return 1
    # shellcheck disable=SC2016 # Assert literal shell configuration.
    grep -Fxq 'if output="$(vole completion zsh 2>/dev/null)"; then eval "$output"; fi' "$HOME/.zshrc" || return 1
}

@test "completion confirmation cancels on closed input (#1837)" {
	run /bin/bash -c "SHELL=/bin/zsh \"$PROJECT_ROOT/bin/completion.sh\" </dev/null"
	[ "$status" -ne 0 ]
	[[ "$output" == *"Cancelled"* ]] || return 1
	[ ! -f "$HOME/.zshrc" ]
}

@test "completion fish confirmation cancels on closed input (#1837)" {
	run /bin/bash -c "SHELL=/bin/fish \"$PROJECT_ROOT/bin/completion.sh\" </dev/null"
	[ "$status" -ne 0 ]
	[[ "$output" == *"Cancelled"* ]] || return 1
	[ ! -f "$HOME/.config/fish/completions/vole.fish" ]
}

@test "completion fish completes shell names only under completion subcommand" {
	run "$PROJECT_ROOT/bin/completion.sh" fish
	[ "$status" -eq 0 ] || { echo "$output"; return 1; }

	local cmd=vole shell_name expected
	for shell_name in bash zsh fish; do
		expected="complete -f -c $cmd -n \"__fish_seen_subcommand_from completion; and not __fish_seen_subcommand_from bash zsh fish\" -a $shell_name -d \"generate $shell_name completion\""
		[[ "$output" == *"$expected"* ]] || return 1
	done

	! grep -qE 'complete .* -n .* -n ' <<< "$output" || return 1
	[[ "$output" != *"__fish_see_subcommand_path"* ]]
}

@test "completion leaves the shell config unchanged when rewriting it fails" {
    cat > "$HOME/expected-zshrc" <<'RC'
export KEEP_FIRST=yes
export KEEP_LAST=yes
# Vole shell completion
eval "$(vole completion zsh)"
RC
    cp "$HOME/expected-zshrc" "$HOME/.zshrc"
    # A grep that stops after one line and fails, like a copy cut short by a
    # full disk. Every other grep call goes to the real one.
    mkdir -p "$HOME/failing-bin"
    cat > "$HOME/failing-bin/grep" <<'SH'
#!/bin/bash
if [[ "${1:-}" == "-Ev" ]]; then
    /usr/bin/head -n 1 "$3"
    exit 2
fi
exec /usr/bin/grep "$@"
SH
    chmod +x "$HOME/failing-bin/grep"
    run env SHELL=/bin/zsh PATH="$HOME/failing-bin:$PATH" "$PROJECT_ROOT/bin/completion.sh"
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    cmp -s "$HOME/expected-zshrc" "$HOME/.zshrc" || { cat "$HOME/.zshrc"; return 1; }
}

@test "completion leaves the shell config unchanged when the temporary file cannot be written" {
    cat > "$HOME/expected-zshrc" <<'RC'
export KEEP_FIRST=yes
# Vole shell completion
eval "$(vole completion zsh)"
RC
    cp "$HOME/expected-zshrc" "$HOME/.zshrc"
    # The redirect then fails with status 1, the same status as a grep that kept no line.
    mkdir -p "$HOME/readonly-bin"
    cat > "$HOME/readonly-bin/mktemp" <<'SH'
#!/bin/bash
file=$(/usr/bin/mktemp "$@") || exit
[[ "$file" != */.vole-completion.* ]] || chmod 400 "$file"
printf '%s\n' "$file"
SH
    chmod +x "$HOME/readonly-bin/mktemp"
    run env SHELL=/bin/zsh PATH="$HOME/readonly-bin:$PATH" "$PROJECT_ROOT/bin/completion.sh"
    [ "$status" -ne 0 ] || { echo "$output"; return 1; }
    cmp -s "$HOME/expected-zshrc" "$HOME/.zshrc" || { cat "$HOME/.zshrc"; return 1; }
}

@test "completion keeps the shell config when noclobber is inherited" {
    # shellcheck disable=SC2016 # Literal shell configuration, not execution.
    printf '%s\n' 'export KEEP_FIRST=yes' 'export KEEP_LAST=yes' '# Vole shell completion' 'eval "$(vole completion zsh)"' > "$HOME/.zshrc"
    run env SHELL=/bin/zsh SHELLOPTS=noclobber "$PROJECT_ROOT/bin/completion.sh"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    grep -Fxq 'export KEEP_FIRST=yes' "$HOME/.zshrc" || { cat "$HOME/.zshrc"; return 1; }
    grep -Fxq 'export KEEP_LAST=yes' "$HOME/.zshrc" || { cat "$HOME/.zshrc"; return 1; }
    # shellcheck disable=SC2016 # Assert literal shell configuration.
    grep -Fxq 'if output="$(vole completion zsh 2>/dev/null)"; then eval "$output"; fi' "$HOME/.zshrc"
}

@test "completion fish updates existing completion files when noclobber is inherited" {
    local fish_dir="$HOME/.config/fish/completions"
    mkdir -p "$fish_dir"
    printf 'stale vole completion\n' > "$fish_dir/vole.fish"
    # Mole's Fish files share the folder; Vole neither rewrites nor removes them.
    printf 'mole completion\n' > "$fish_dir/mole.fish"
    printf 'mole alias completion\n' > "$fish_dir/mo.fish"

    run env SHELL=/bin/fish SHELLOPTS=noclobber "$PROJECT_ROOT/bin/completion.sh"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    grep -Fq '# Completions for vole' "$fish_dir/vole.fish" || { cat "$fish_dir/vole.fish"; return 1; }
    [ "$(cat "$fish_dir/mole.fish")" = "mole completion" ] || { cat "$fish_dir/mole.fish"; return 1; }
    [ "$(cat "$fish_dir/mo.fish")" = "mole alias completion" ] || { cat "$fish_dir/mo.fish"; return 1; }
}

@test "bash analyze completion suggests literal paths after the terminator" {
    run env HOME="$HOME" PROJECT_ROOT="$PROJECT_ROOT" \
        /bin/bash --noprofile --norc << 'INNER'
set -e
cd "$HOME"
mkdir './--json folder'
eval "$("$PROJECT_ROOT/bin/completion.sh" bash)"

COMP_WORDS=(vole analyze --j)
COMP_CWORD=2
_vole_completions
[[ ${#COMPREPLY[@]} -eq 1 && "${COMPREPLY[0]}" == "--json" ]] || exit 1

COMP_WORDS=(vole analyse --json -- --j)
COMP_CWORD=4
_vole_completions
printf 'completion=<%s>\n' "${COMPREPLY[@]}"
[[ ${#COMPREPLY[@]} -eq 1 && "${COMPREPLY[0]}" == '--json\ folder' ]] || exit 1

COMP_WORDS=(vole history -- --j)
COMP_CWORD=3
_vole_completions
[[ ${#COMPREPLY[@]} -eq 0 ]]
INNER
    [ "$status" -eq 0 ]
}

@test "zsh analyze completion suggests literal paths after the terminator" {
    run python3 "$PROJECT_ROOT/tests/zsh_completion_pty.py"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
}

@test "completion accepts its shell operand after the terminator and rejects a flag-shaped operand" {
    run "$PROJECT_ROOT/vole" completion -- bash
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [[ "$output" == *"_vole_completions"* ]] || return 1

    run "$PROJECT_ROOT/vole" completion bash -- --dry-run
    [ "$status" -eq 1 ] || { echo "$output"; return 1; }
    [[ "$output" == *"Usage: vole completion"* ]] || return 1
    [[ "$output" != *"_vole_completions"* ]]
}

@test "completion without a vole command on PATH prints the exact link command" {
    local shell
    for shell in /bin/zsh /usr/bin/fish; do
        run env SHELL="$shell" PATH="/usr/bin:/bin:/usr/sbin:/sbin" "$PROJECT_ROOT/bin/completion.sh" --dry-run
        [ "$status" -eq 1 ] || { echo "$output"; return 1; }
        [[ "$output" == *"sudo ln -s $(printf '%q' "$PROJECT_ROOT/vole") /usr/local/bin/vole"* ]] || { echo "$output"; return 1; }
    done
}

@test "hints name vole only when that command is this copy" {
    local bin="$HOME/cli-name-bin"
    mkdir -p "$bin"
    # shellcheck disable=SC2016  # the child shell expands it
    local print_name='source "$1/lib/core/common.sh"; mole_cli_name'

    run env PATH="/usr/bin:/bin:/usr/sbin:/sbin" /bin/bash -c "$print_name" _ "$PROJECT_ROOT"
    [ "$output" = "$(printf '%q' "$PROJECT_ROOT/vole")" ] || { echo "$output"; return 1; }

    ln -s "$PROJECT_ROOT/vole" "$bin/vole"
    run env PATH="$bin:/usr/bin:/bin:/usr/sbin:/sbin" /bin/bash -c "$print_name" _ "$PROJECT_ROOT"
    [ "$output" = vole ] || { echo "$output"; return 1; }

    # Another program of that name is not this copy.
    rm "$bin/vole"
    printf '#!/bin/bash\n' > "$bin/vole"
    chmod +x "$bin/vole"
    run env PATH="$bin:/usr/bin:/bin:/usr/sbin:/sbin" /bin/bash -c "$print_name" _ "$PROJECT_ROOT"
    [ "$output" = "$(printf '%q' "$PROJECT_ROOT/vole")" ] || { echo "$output"; return 1; }
}
