//go:build unix

package main

import (
	"os"
	"syscall"
)

// ownedByMe reports whether the file belongs to the user running the app.
func ownedByMe(info os.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return false
	}
	return int(st.Uid) == os.Getuid()
}
