#!/usr/bin/env bash
# Post-deploy smoke check (run by warm.sh, or on its own). Read only:
#   1. the API, console and SME app answer;
#   2. the API's database client matches the database: every column of every table is read once (db-client-smoke.ts).
# Exit 1 on any failure, with what failed. 27 Nov 2026: added after a missed `prisma generate` broke every approve.
set -uo pipefail
cd "$(dirname "$0")/.."
fail=0
for u in http://localhost:4000/healthz http://localhost:3100/login http://localhost:3101/; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$u")
  printf 'smoke %-36s %s\n' "$u" "$code"
  [ "$code" = 200 ] || fail=1
done
if [ -f .env ]; then set -a; . ./.env; set +a; fi
(cd apps/api && npx --no-install tsx scripts/db-client-smoke.ts 2>&1 | grep -v 'npm notice') || fail=1
if [ "$fail" = 0 ]; then echo 'post-deploy check: ok'; else echo 'post-deploy check: FAILED (see above)'; exit 1; fi
