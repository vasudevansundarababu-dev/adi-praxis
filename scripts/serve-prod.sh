#!/usr/bin/env bash
# Owner, 27 Nov 2026 ("fix the speed issue"): serve the console (:3100) and the SME app (:3101) from production builds
# (next build + next start) instead of next dev, which compiled every page on its first visit. The API runs as before.
#   scripts/serve-prod.sh           build both apps, then serve
#   scripts/serve-prod.sh --no-build serve the last builds
# Builds go to .next-prod (NEXT_DIST_DIR), so a running next dev (.next) keeps serving while they build.
# Rollback to next dev: stop this, then run scripts/serve-dev.sh. After a start, run scripts/warm.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
export NEXT_DIST_DIR=.next-prod NEXT_TELEMETRY_DISABLED=1
if [[ "${1:-}" != "--no-build" ]]; then
  nice -n 10 pnpm --filter @praxis/web build
  nice -n 10 pnpm --filter @praxis/candidate build
fi
pnpm --filter @praxis/api dev &
pnpm --filter @praxis/web start &
pnpm --filter @praxis/candidate start &
trap 'kill 0' INT TERM
wait
