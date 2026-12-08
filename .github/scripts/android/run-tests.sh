#!/usr/bin/env bash
set -uo pipefail

RUNTIME="${1:?usage: run-tests.sh <qjs|v8>}"
TARGET=(-U -f com.android.settings --runtime "$RUNTIME")

# Exceed frida-test's 600s -t so hung teardown still terminates in time to dump logcat below.
RUN_TIMEOUT=660

timeout --kill-after=30 "$RUN_TIMEOUT" npm run test:integration:suites:android -- --runtime "$RUNTIME" -o test-results.json > test-output-android.log 2>&1
status=$?

# Invoke CLI checks directly; `npm run test:integration:cli:android -- --runtime` would only pass flags to the last `&&` command.
timeout --kill-after=30 "$RUN_TIMEOUT" node ./tests/integration/cli/load-error.mjs "${TARGET[@]}" >> test-output-android.log 2>&1
cli_status=$?
if [ "$cli_status" -eq 0 ]; then
  timeout --kill-after=30 "$RUN_TIMEOUT" node ./tests/integration/cli/aborted-run.mjs "${TARGET[@]}" >> test-output-android.log 2>&1
  cli_status=$?
fi
if [ "$cli_status" -eq 0 ]; then
  timeout --kill-after=30 "$RUN_TIMEOUT" node ./tests/integration/cli/reporting.mjs "${TARGET[@]}" >> test-output-android.log 2>&1
  cli_status=$?
fi
if [ "$status" -eq 0 ]; then
  status=$cli_status
fi

cat test-output-android.log

{
  echo "### Android ($RUNTIME)"
  echo '```'
  cat test-output-android.log
  echo '```'
} >> "$GITHUB_STEP_SUMMARY"

if [ "$status" -ne 0 ]; then
  # a crashed target only shows up in logcat; frida-test itself just reports "Script was destroyed unexpectedly"
  echo "Tests failed (exit $status), saving thread stacks and logcat to logcat-android.txt"
  {
    echo "===== thread stacks of the target app ====="
    for pid in $(adb shell pidof com.android.settings | tr -d '\r'); do
      echo "--- PID $pid, Java ---"
      adb shell debuggerd -j "$pid"
      echo "--- PID $pid, native ---"
      adb shell debuggerd -b "$pid"
    done
    echo "===== crash buffer ====="
    adb logcat -d -b crash
    echo "===== tombstones ====="
    adb shell 'ls -l /data/tombstones/ 2>/dev/null; for f in $(ls -t /data/tombstones/tombstone_* 2>/dev/null | head -1); do cat "$f"; done'
    echo "===== main, system and events buffers ====="
    adb logcat -d -b main,system,events
  } > logcat-android.txt 2>&1
fi

exit "$status"
