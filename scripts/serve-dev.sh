#!/usr/bin/env bash
# Rollback (owner, 27 Nov 2026): serve the API, the console and the SME app with next dev, as before the production build.
set -euo pipefail
cd "$(dirname "$0")/.."
exec pnpm -r --parallel --filter './apps/*' dev
