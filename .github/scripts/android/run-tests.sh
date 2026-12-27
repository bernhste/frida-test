#!/usr/bin/env bash
set -uo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: run-tests.sh <qjs|v8>..." >&2
  exit 2
fi
# The package that will be published, installed by the workflow. `npx frida-test` would run the build of this repository.
if [ ! -f "${FRIDA_TEST_CLI:-}" ]; then
  echo "FRIDA_TEST_CLI must be the bin/frida-test.js of the installed package, not '${FRIDA_TEST_CLI:-}'" >&2
  exit 2
fi
# In this repository, the import of frida-test/protocol.js in the agent runtime resolves to the repository's own dist/.
npm run build || exit 1

CLI_CHECKS=(load-error aborted-run reporting)
# Exceed frida-test's 600s -t so hung teardown still terminates in time to dump logcat below.
RUN_TIMEOUT=660

# a crashed target only shows up in logcat; frida-test itself just reports "Script was destroyed unexpectedly"
save_logcat() {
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
  } > "$1" 2>&1
}

# The suites and the CLI checks of one runtime; the files it writes carry the runtime's name.
run_runtime() {
  local runtime="$1"
  local target=(-U -f com.android.settings --runtime "$runtime")
  local cli_log="test-output-cli-$runtime.log"

  timeout --kill-after=30 "$RUN_TIMEOUT" node "$FRIDA_TEST_CLI" "${target[@]}" -o "test-results-$runtime.json" ./tests/integration/suites/
  local status=$?

  # The CLI checks start $FRIDA_TEST_CLI, too. Invoke them directly; `npm run test:integration:cli:android -- --runtime` would only pass flags to the last `&&` command.
  local cli_status=0
  for check in "${CLI_CHECKS[@]}"; do
    timeout --kill-after=30 "$RUN_TIMEOUT" node "./tests/integration/cli/$check.mjs" "${target[@]}" 2>&1 | tee -a "$cli_log"
    cli_status=${PIPESTATUS[0]}
    if [ "$cli_status" -ne 0 ]; then
      break
    fi
  done

  # the suites are summarized from test-results-<runtime>.json by the workflow; the CLI checks only write a log
  {
    if [ "$cli_status" -eq 0 ]; then
      echo "## CLI checks ($runtime): ✅ Passed"
    else
      echo "## CLI checks ($runtime): ❌ Failed"
      echo
      echo '````text'
      tail -n 200 "$cli_log"
      echo '````'
    fi
    echo
  } >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"

  if [ "$status" -eq 0 ]; then
    status=$cli_status
  fi
  if [ "$status" -ne 0 ]; then
    echo "Tests on $runtime failed (exit $status), saving thread stacks and logcat to logcat-android-$runtime.txt"
    save_logcat "logcat-android-$runtime.txt"
  fi
  return "$status"
}

# one runtime failing doesn't stop the other: their results are what tells the two apart
overall=0
for runtime in "$@"; do
  run_runtime "$runtime" || overall=$?
done
exit "$overall"
