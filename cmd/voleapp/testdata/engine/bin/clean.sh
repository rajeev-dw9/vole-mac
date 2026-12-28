#!/bin/bash
# Fake engine: the app reads this list to know which sections a clean preview
# will visit (see expectedSections in jobs.go). Copied from the real
# bin/clean.sh; the fake's entry script answers `clean --dry-run` itself.
# shellcheck disable=SC2034
readonly CLEAN_SECTION_NAMES=(
    "System"
    "User essentials"
    "App caches"
    "Browsers"
    "Cloud & Office"
    "Developer tools"
    "Apps & utilities"
    "Virtualization"
    "Application Support"
    "App leftovers"
    "Apple Silicon updates"
    "Device backups & firmware"
    "Time Machine"
    "Large files"
    "Project artifacts"
)
exit 0
