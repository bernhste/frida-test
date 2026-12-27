#!/usr/bin/env bash
set -euo pipefail

# The tests run the installed package, whose frida can be newer than the one of package-lock.json.
PACKAGE_BIN="$(dirname "${FRIDA_TEST_CLI:?must be the bin/frida-test.js of the installed package}")"
FRIDA_VERSION=$(node -p "require('$PACKAGE_BIN/../node_modules/frida/package.json').version")
echo "Frida version: $FRIDA_VERSION"

CACHE_DIR="$HOME/.cache/frida-test/frida-server"
BINARY="frida-server-${FRIDA_VERSION}-android-x86_64"
CACHED_BINARY="$CACHE_DIR/$BINARY"
READY_TIMEOUT=30

if [ ! -f "$CACHED_BINARY" ]; then
  echo "Downloading $BINARY"
  mkdir -p "$CACHE_DIR"
  # the SHA-256 GitHub computed when the asset was uploaded; needs GH_TOKEN, as runners without a token hit the rate limit
  digest="$(gh api "repos/frida/frida/releases/tags/${FRIDA_VERSION}" --jq ".assets[] | select(.name == \"${BINARY}.xz\") | .digest")"
  if [[ "$digest" != sha256:* ]]; then
    echo "The release $FRIDA_VERSION of Frida has no SHA-256 of ${BINARY}.xz" >&2
    exit 1
  fi
  wget -q -O "${BINARY}.xz" "https://github.com/frida/frida/releases/download/${FRIDA_VERSION}/${BINARY}.xz"
  echo "${digest#sha256:}  ${BINARY}.xz" | sha256sum --check
  unxz "${BINARY}.xz"
  mv "$BINARY" "$CACHED_BINARY"
else
  echo "Using cached $BINARY"
fi

adb push "$CACHED_BINARY" /data/local/tmp/frida-server
adb shell "chmod 755 /data/local/tmp/frida-server"
adb shell "nohup /data/local/tmp/frida-server >/data/local/tmp/frida.log 2>&1 </dev/null &"

PROBE='
import frida from "frida";
const device = await frida.getUsbDevice({ timeout: 1000 });
await device.enumerateProcesses();
process.exit(0);
'
for _ in $(seq "$READY_TIMEOUT"); do
  if (cd "$PACKAGE_BIN" && node --input-type=module -e "$PROBE") 2>/dev/null; then
    echo "frida-server answers"
    exit 0
  fi
  sleep 1
done

echo "frida-server did not answer within $READY_TIMEOUT s, its log:" >&2
adb shell cat /data/local/tmp/frida.log >&2 || true
exit 1
