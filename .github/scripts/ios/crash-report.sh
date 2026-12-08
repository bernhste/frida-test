#!/usr/bin/env bash
set -uo pipefail

PROCESS="$1"
COPY_TO="${2:-}"
REPORT_TIMEOUT=60

REPORT_DIRS=(
  "$HOME/Library/Logs/DiagnosticReports"
  /Library/Logs/DiagnosticReports
  "$HOME"/Library/Developer/CoreSimulator/Devices/*/data/Library/Logs/CrashReporter
)

# Match both JSON .ips and legacy text .crash headers.
if [[ "$PROCESS" =~ ^[0-9]+$ ]]; then
  pattern="\"pid\" ?: ?$PROCESS,|^Process: .*\\[$PROCESS\\]"
else
  pattern="\"procName\" ?: ?\"$PROCESS\"|^Process: +$PROCESS \\["
fi

SUMMARY='
import json, sys
text = open(sys.argv[1], errors="replace").read()
_, _, body = text.partition("\n")
try:
    report = json.loads(body)
except ValueError:
    sys.exit(0)  # a .crash text report: the whole report follows
images = report.get("usedImages", [])
print("Exception:", json.dumps(report.get("exception")), json.dumps(report.get("termination", {}).get("indicator")))
if "asi" in report:
    print("Application specific information:", json.dumps(report["asi"]))
thread_index = report["faultingThread"]
thread = report["threads"][thread_index]
print("Crashed thread %d: %s" % (thread_index, json.dumps(thread.get("queue") or thread.get("name"))))
for frame in thread.get("frames", [])[:40]:
    index = frame.get("imageIndex", -1)
    image = images[index] if 0 <= index < len(images) else {}
    if "symbol" in frame:
        where = "%s + %d" % (frame["symbol"], frame.get("symbolLocation", 0))
    else:
        where = "+ %s" % hex(frame.get("imageOffset", 0))
    print("  %s  %s" % (image.get("name", "???"), where))
'

reports=()
# ReportCrash writes asynchronously to a hidden temp file before renaming; /Library/Logs requires root.
for _ in $(seq "$REPORT_TIMEOUT"); do
  while IFS= read -r report; do
    reports+=("$report")
  done < <(sudo -n find "${REPORT_DIRS[@]}" -type f \( -name '*.ips' -o -name '*.crash' \) ! -name '.*' -mmin -60 2>/dev/null |
    while IFS= read -r file; do sudo -n grep -qE "$pattern" "$file" 2>/dev/null && echo "$file"; done)
  [ "${#reports[@]}" -gt 0 ] && break
  sleep 1
done

if [ "${#reports[@]}" -eq 0 ]; then
  echo "No crash report of $PROCESS within $REPORT_TIMEOUT s in:"
  printf '  %s\n' "${REPORT_DIRS[@]}"
  exit 1
fi

for report in "${reports[@]}"; do
  echo "Crash report of $PROCESS: $report"
  sudo -n cat "$report" | python3 -c "$SUMMARY" /dev/stdin || true
  echo "::group::Crash report $report"
  sudo -n cat "$report"
  echo "::endgroup::"
  if [ -n "$COPY_TO" ]; then
    mkdir -p "$COPY_TO"
    sudo -n cp "$report" "$COPY_TO/" && sudo -n chown "$(whoami)" "$COPY_TO/$(basename "$report")"
  fi
done
