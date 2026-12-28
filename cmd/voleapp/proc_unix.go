//go:build unix

package main

import (
	"os/exec"
	"syscall"
)

// setProcessGroup puts the engine in its own process group, so stopping it
// also stops the helpers the script started (du, find, mdfind, ...).
func setProcessGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

// terminateGroup asks the engine's process group to stop. SIGTERM lets the
// script's own traps remove its temporary files.
func terminateGroup(cmd *exec.Cmd) error {
	if cmd.Process == nil {
		return nil
	}
	return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
}

// killGroup ends whatever is left of the group after the grace period.
func killGroup(cmd *exec.Cmd) {
	if cmd.Process == nil {
		return
	}
	_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
}
