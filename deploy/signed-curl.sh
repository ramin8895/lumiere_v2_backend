#!/usr/bin/env bash
# Signed request to lumiere-api or to the NexCart feed (same HMAC scheme both ways).
#   signed-curl.sh GET  http://127.0.0.1:4100 /api/admin/overview
#   signed-curl.sh POST http://127.0.0.1:4100 /api/admin/sync/run
#   signed-curl.sh GET  http://127.0.0.1:4000 '/api/lumiere/sync/merchants'
# The secret is read from $LUMIERE_ENV (default: the lumiere-api .env) so it never appears in shell history.
set -euo pipefail
METHOD="${1:?method}"; BASE="${2:?base url}"; PATH_Q="${3:?path[?query]}"
ENV_FILE="${LUMIERE_ENV:-/var/www/lumiere/lumiere_v2_backend/.env}"
SECRET="$(grep -E '^LUMIERE_SYNC_SECRET=' "$ENV_FILE" | head -1 | cut -d= -f2-)"
[ -n "$SECRET" ] || { echo "LUMIERE_SYNC_SECRET not found in $ENV_FILE" >&2; exit 1; }
TS="$(date +%s%3N)"
SIG="$(printf '%s' "$TS.$METHOD.$PATH_Q" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $NF}')"
curl -sS -X "$METHOD" -H "x-lumiere-timestamp: $TS" -H "x-lumiere-signature: $SIG" -H 'content-type: application/json' "$BASE$PATH_Q"
echo
