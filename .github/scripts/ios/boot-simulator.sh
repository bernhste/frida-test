#!/usr/bin/env bash
set -euo pipefail

# e.g. 26.5; without it, the newest iOS runtime
version="${IOS_SIMULATOR_VERSION:-}"
devices="$(xcrun simctl list devices available -j)"
# Key format: com.apple.CoreSimulator.SimRuntime.iOS-26-2
udid="$(jq -r --arg version "${version//./-}" '[.devices | to_entries[] | select(.key | test("\\.iOS-[0-9-]+$"))
  | select($version == "" or (.key | endswith(".iOS-" + $version)))]
  | sort_by(.key | capture("\\.iOS-(?<v>[0-9-]+)$").v | split("-") | map(tonumber)) | reverse
  | [.[].value[]] | (map(select(.name | startswith("iPhone"))) + .) | first | .udid' <<<"$devices")"
if [ -z "$udid" ] || [ "$udid" = "null" ]; then
  echo "No available iOS ${version:-} simulator; available runtimes:" >&2
  xcrun simctl list runtimes >&2
  exit 1
fi

echo "Booting simulator $udid"
xcrun simctl boot "$udid" || true
# e.g. to set up the job while it boots
if [ "${1:-}" = "--no-wait" ]; then
  exit 0
fi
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
