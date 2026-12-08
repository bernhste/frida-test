#!/usr/bin/env bash
set -euo pipefail

devices="$(xcrun simctl list devices available -j)"
# Key format: com.apple.CoreSimulator.SimRuntime.iOS-26-2
udid="$(jq -r '[.devices | to_entries[] | select(.key | test("\\.iOS-[0-9-]+$"))]
  | sort_by(.key | capture("\\.iOS-(?<v>[0-9-]+)$").v | split("-") | map(tonumber)) | reverse
  | [.[].value[]] | (map(select(.name | startswith("iPhone"))) + .) | first | .udid' <<<"$devices")"
if [ -z "$udid" ] || [ "$udid" = "null" ]; then
  echo "No available iOS simulator" >&2
  exit 1
fi

echo "Booting simulator $udid"
xcrun simctl boot "$udid" || true
xcrun simctl bootstatus "$udid" -b
# bootstatus can return before SpringBoard is ready, stalling the first app launch for minutes; warm it up here.
start=$SECONDS
if xcrun simctl launch "$udid" com.apple.Preferences >/dev/null; then
  echo "The first app launch took $((SECONDS - start)) s"
  xcrun simctl terminate "$udid" com.apple.Preferences || true
else
  echo "::warning::Settings didn't launch in the simulator after $((SECONDS - start)) s"
fi
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "udid=$udid" >> "$GITHUB_OUTPUT"
fi
