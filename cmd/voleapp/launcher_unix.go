//go:build unix

package main

import (
	"os/exec"
	"syscall"
)

// detach gives the process a session of its own: launchd may end everything
// left in an app's process group once the app has exited.
func detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}
