#!/usr/bin/env bash
set -uo pipefail

# the Frida script runtime to run everything on: qjs or v8
RUNTIME="${1:?usage: run-tests.sh <qjs|v8>}"
TARGET=(-U -f com.android.settings --runtime "$RUNTIME")

# frida-test aborts after 600 s (its -t); `timeout` ends a run whose cleanup hangs too, e.g. unloading the script
# from a crashed target, so the logcat dump below still runs within the job's time limit.
RUN_TIMEOUT=660

timeout --kill-after=30 "$RUN_TIMEOUT" npm run test:integration:suites:android -- --runtime "$RUNTIME" -o test-results.json > test-output-android.log 2>&1
status=$?

# integration checks of the CLI itself, e.g. that a suite throwing at load time is reported with its own error;
# called directly rather than through test:integration:cli:android, whose `&&` chain would pass --runtime to the last
# check only (the host CLI is already built by the suites run above)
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
  echo "### Test host Android ($RUNTIME)"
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
