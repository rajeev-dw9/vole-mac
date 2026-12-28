//go:build !unix

package main

import "os"

func ownedByMe(os.FileInfo) bool { return true }
