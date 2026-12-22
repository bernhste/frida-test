#!/usr/bin/env bash
set -euo pipefail

# The emulator runner starts its script once sys.boot_completed is set, while the system still delivers the boot
# broadcasts, which start many apps: a snapshot or a test run from that moment has a busy system.

# no DeviceConfig flag pushes by Google Play services, which on API 36 flood system_server with
# SettingsToPropertiesMapper errors while the tests run; the command exists from API 30
adb shell device_config set_sync_disabled_for_tests persistent || true
# no crash or ANR dialog of another app in front of the target; frida-test reports a crashed or hanging target itself
adb shell settings put global hide_error_dialogs 1
# returns once every boot broadcast (e.g. BOOT_COMPLETED, LOCKED_BOOT_COMPLETED) is delivered
adb shell am wait-for-broadcast-idle
