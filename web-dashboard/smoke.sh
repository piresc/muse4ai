#!/usr/bin/env bash
set -euo pipefail
base=${1:?Usage: smoke.sh https://your-tailnet-host:6092}
status() { curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$@"; }
curl -fsS --max-time 10 "$base/v1/status" | jq -e '.service == "muse4ai" and .key.scope == "generate"' >/dev/null
curl -fsS --max-time 10 "$base/v1/employees" | jq -e '(.employees | type) == "array"' >/dev/null
[[ $(status "$base/v1/openapi.json") == 404 ]]
[[ $(status -X POST -H 'Origin: https://example.org' "$base/v1/jobs") == 403 ]]
[[ $(status -X POST -H "Origin: $base" -H 'Content-Type: application/json' -d '{}' "$base/v1/jobs") == 400 ]]
for location in local smb; do
  [[ $(status -G --data-urlencode "p=$location/../../.ssh/config" "$base/api/library/file") == 404 ]]
done
printf 'Dashboard API, permissions and library boundary passed\n'
