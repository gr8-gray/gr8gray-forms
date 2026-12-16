#!/usr/bin/env bash
# Waits until a Worker answers with the commit it should be running.
# Usage: wait-for-version.sh <origin> <sha>
set -euo pipefail
for attempt in $(seq 1 10); do
  got=$(curl -sS --max-time 10 -o /dev/null -D - "$1/teaser" | tr -d '\r' | awk 'tolower($1) == "x-gr8gray-version:" { print $2 }') || got=""
  if [ "$got" = "$2" ]; then
    echo "serving $2"
    exit 0
  fi
  echo "attempt $attempt: serving '${got:-no version header}', waiting for $2"
  sleep 6
done
echo "::error::[GK-DEPLOYED-SHA] the Worker does not serve commit $2"
exit 1
