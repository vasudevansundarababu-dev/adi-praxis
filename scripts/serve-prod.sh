#!/usr/bin/env bash
# Owner, 27 Nov 2026 ("fix the speed issue"): serve the console (:3100) and the SME app (:3101) from production builds
# (next build + next start) instead of next dev, which compiled every page on its first visit. The API runs as before.
#
# Deploy: git fast-forward → scripts/build-prod.sh (builds into .next-build while the live servers keep serving) →
#         stop this → scripts/serve-prod.sh --no-build (swaps .next-build in as .next-prod, a few seconds) → scripts/warm.sh
#   scripts/serve-prod.sh            build both apps (into .next-prod), then serve
#   scripts/serve-prod.sh --no-build serve the last build (a newer .next-build is swapped in first)
# Rollback to next dev: stop this, then scripts/serve-dev.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
export NEXT_DIST_DIR=.next-prod NEXT_TELEMETRY_DISABLED=1
if [[ "${1:-}" != "--no-build" ]]; then
  nice -n 10 pnpm --filter @praxis/web build
  nice -n 10 pnpm --filter @praxis/candidate build
else
  for app in apps/web apps/candidate; do
    if [[ -d "$app/.next-build" ]]; then rm -rf "$app/.next-prod.old"; [[ -d "$app/.next-prod" ]] && mv "$app/.next-prod" "$app/.next-prod.old"; mv "$app/.next-build" "$app/.next-prod"; fi
  done
fi
pnpm --filter @praxis/api dev &
pnpm --filter @praxis/web start &
pnpm --filter @praxis/candidate start &
trap 'kill 0' INT TERM
wait
