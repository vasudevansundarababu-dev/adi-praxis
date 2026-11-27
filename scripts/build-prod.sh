#!/usr/bin/env bash
# Build the console and the SME app for production into .next-build, while the running servers keep serving
# .next-prod. Then restart with scripts/serve-prod.sh --no-build, which swaps .next-build in.
set -euo pipefail
cd "$(dirname "$0")/.."
export NEXT_DIST_DIR=.next-build NEXT_TELEMETRY_DISABLED=1
# The API's database client must match the schema (a migration adds columns): regenerate it on every build, then the
# restart (serve-prod.sh) loads it. 27 Nov 2026: without this, every approve failed after the backing column was added.
pnpm --filter @praxis/api exec prisma generate
nice -n 10 pnpm --filter @praxis/web build
nice -n 10 pnpm --filter @praxis/candidate build
echo "Built. Restart: stop the serving tab, then scripts/serve-prod.sh --no-build"
