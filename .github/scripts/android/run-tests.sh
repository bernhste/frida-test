#!/usr/bin/env bash
set -uo pipefail

RUNTIME="${1:?usage: run-tests.sh <qjs|v8>}"
TARGET=(-U -f com.android.settings --runtime "$RUNTIME")
CLI_CHECKS=(load-error aborted-run reporting)

# Exceed frida-test's 600s -t so hung teardown still terminates in time to dump logcat below.
RUN_TIMEOUT=660

timeout --kill-after=30 "$RUN_TIMEOUT" npm run test:integration:suites:android -- --runtime "$RUNTIME" -o test-results.json
status=$?

# Invoke CLI checks directly; `npm run test:integration:cli:android -- --runtime` would only pass flags to the last `&&` command.
cli_status=0
for check in "${CLI_CHECKS[@]}"; do
  timeout --kill-after=30 "$RUN_TIMEOUT" node "./tests/integration/cli/$check.mjs" "${TARGET[@]}" 2>&1 | tee -a test-output-cli.log
  cli_status=${PIPESTATUS[0]}
  if [ "$cli_status" -ne 0 ]; then
    break
  fi
done

# the suites are summarized from test-results.json by the workflow; the CLI checks only write a log
{
  if [ "$cli_status" -eq 0 ]; then
    echo "## CLI checks ($RUNTIME): ✅ Passed"
  else
    echo "## CLI checks ($RUNTIME): ❌ Failed"
    echo
    echo '````text'
    tail -n 200 test-output-cli.log
    echo '````'
  fi
  echo
} >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"

if [ "$status" -eq 0 ]; then
  status=$cli_status
fi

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
