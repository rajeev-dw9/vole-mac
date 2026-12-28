#!/bin/bash
# Fake engine: the app reads the task names from this file to know what an
# optimize preview will report (see optimizeTaskNames in jobs.go). The calls
# are copied from the real lib/optimize/catalog.sh; the names match the fake
# `optimize --dry-run`.
_optimize_catalog_register() { :; }

_optimize_catalog_register cache_refresh opt_cache_refresh \
    "Finder Cache Refresh" "Finder Cache Refresh" \
    "Refresh QuickLook thumbnails & icon services cache" true
_optimize_catalog_register saved_state_cleanup opt_saved_state_cleanup \
    "App State Cleanup" "App State Cleanup" \
    "Remove old saved application states (30+ days)" true
_optimize_catalog_register fix_broken_configs opt_fix_broken_configs \
    "Broken Config Repair" "Broken Config Repair" \
    "Fix corrupted preferences files" true
_optimize_catalog_register network_optimization opt_network_optimization \
    "Network Cache Refresh" "Network Cache Refresh" \
    "Refresh DNS cache" true
_optimize_catalog_register sqlite_vacuum opt_sqlite_vacuum \
    "Database Optimization" "Database Optimization" \
    "Compress SQLite databases for Mail, Safari & Messages (skips if apps are running)" true
_optimize_catalog_register prevent_network_dsstore opt_prevent_network_dsstore \
    "Prevent Finder .DS_Store" "Prevent Finder .DS_Store" \
    "Set a persistent Finder preference to stop writing .DS_Store on SMB/AFP/NFS and USB volumes" true
_optimize_catalog_register legacy_overrides_audit opt_legacy_overrides_audit \
    "Legacy Overrides" "Legacy Overrides" \
    "Remove hidden App Nap and disk-image verification overrides left by old tweak tools" true
_optimize_catalog_register network_stack_optimize opt_network_stack_optimize \
    "Network Stack Refresh" "Network Stack Refresh" \
    "Flush routing table and ARP cache to resolve network issues" true
_optimize_catalog_register disk_permissions_repair opt_disk_permissions_repair \
    "Permission Repair" "Permission Repair" \
    "Fix user directory permission issues" true
_optimize_catalog_register spotlight_index_optimize opt_spotlight_index_optimize \
    "Spotlight Optimization" "Spotlight Optimization" \
    "Rebuild index if search is slow (smart detection)" true
_optimize_catalog_register spotlight_orphan_rules_cleanup opt_prune_spotlight_orphan_rules \
    "Spotlight Orphan Rules" "Spotlight Orphan Rules" \
    "Remove Spotlight search-rule entries for apps that are no longer installed" true
_optimize_catalog_register periodic_maintenance opt_periodic_maintenance \
    "Periodic Maintenance" "Periodic Maintenance" \
    "Run macOS daily/weekly/monthly maintenance scripts if stale" true
_optimize_catalog_register shared_file_list_repair opt_shared_file_list_repair \
    "Shared File Lists" "Shared File Lists" \
    "Repair corrupted Finder favorites and recent documents" true
_optimize_catalog_register disk_verify opt_disk_verify \
    "Disk Health" "Disk Health" \
    "Verify filesystem integrity" true
_optimize_catalog_register login_items_audit opt_login_items_audit \
    "Login Items" "Login Items Audit" \
    "Audit login items for broken entries" true
_optimize_catalog_register quarantine_cleanup opt_quarantine_cleanup \
    "Quarantine Database Cleanup" "Quarantine Database Cleanup" \
    "Clear Gatekeeper download tracking history" true
_optimize_catalog_register launch_agents_cleanup opt_launch_agents_cleanup \
    "Launch Agents Cleanup" "Launch Agents Cleanup" \
    "Report LaunchAgents whose binaries no longer exist" true
_optimize_catalog_register notification_cleanup opt_notification_cleanup \
    "Notifications" "Notifications" \
    "Clean old delivered notifications to reduce database bloat" true
_optimize_catalog_register coreduet_cleanup opt_coreduet_cleanup \
    "Usage Data" "Usage Data" \
    "Clean old usage tracking data" true
