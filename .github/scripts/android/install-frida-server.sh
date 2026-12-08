#!/usr/bin/env bash
set -euo pipefail

FRIDA_VERSION=$(node -p "require('./node_modules/frida/package.json').version")
echo "Frida version: $FRIDA_VERSION"

CACHE_DIR="$HOME/.cache/frida-test/frida-server"
BINARY="frida-server-${FRIDA_VERSION}-android-x86_64"
CACHED_BINARY="$CACHE_DIR/$BINARY"

if [ ! -f "$CACHED_BINARY" ]; then
  echo "Downloading $BINARY"
  mkdir -p "$CACHE_DIR"
  wget -O "${BINARY}.xz" "https://github.com/frida/frida/releases/download/${FRIDA_VERSION}/${BINARY}.xz"
  unxz "${BINARY}.xz"
  mv "$BINARY" "$CACHED_BINARY"
else
  echo "Using cached $BINARY"
fi

adb push "$CACHED_BINARY" /data/local/tmp/frida-server
adb shell "chmod 755 /data/local/tmp/frida-server"
adb shell "nohup /data/local/tmp/frida-server >/data/local/tmp/frida.log 2>&1 </dev/null &"

sleep 2
adb shell "ps | grep frida-server"
