#!/bin/sh
# Authoring core regression suite: the api files in apps/api/test/CORE-REGRESSION.txt, the candidate (SME app) files
# in apps/candidate/test/CORE-REGRESSION.txt and the console files in apps/web/test/CORE-REGRESSION.txt.
# See TEST-AUDIT.md at the repository root.
#
# Usage:
#   scripts/core-regression.sh           use TEST_DATABASE_URL (database name must be praxis_test) and REDIS_URL
#   scripts/core-regression.sh --docker  start a throwaway pgvector PostgreSQL and Redis on free local ports, run,
#                                        then remove both containers (needs Docker; images pgvector/pgvector:pg16
#                                        and redis:7-alpine already pulled)
# Never point TEST_DATABASE_URL at a build or pilot database.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)

if [ "${1:-}" = "--docker" ]; then
  shift
  tag="praxis-core-$$"
  free_port() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }
  pg_port=$(free_port); redis_port=$(free_port)
  cleanup() { docker rm -f "$tag-pg" "$tag-redis" >/dev/null 2>&1 || true; }
  trap cleanup EXIT INT TERM
  docker run -d --name "$tag-pg" -e POSTGRES_USER=praxis -e POSTGRES_PASSWORD=praxis -e POSTGRES_DB=praxis_test \
    -p "127.0.0.1:$pg_port:5432" --tmpfs /var/lib/postgresql/data pgvector/pgvector:pg16 >/dev/null
  docker run -d --name "$tag-redis" -p "127.0.0.1:$redis_port:6379" redis:7-alpine >/dev/null
  until docker exec "$tag-pg" pg_isready -U praxis -d praxis_test >/dev/null 2>&1; do sleep 0.5; done
  export TEST_DATABASE_URL="postgresql://praxis:praxis@127.0.0.1:$pg_port/praxis_test"
  export REDIS_URL="redis://127.0.0.1:$redis_port"
fi

: "${TEST_DATABASE_URL:?set TEST_DATABASE_URL (a praxis_test database) or pass --docker}"
: "${REDIS_URL:?set REDIS_URL or pass --docker}"
export DATABASE_URL="$TEST_DATABASE_URL"

cd "$repo/apps/api"
npx --no-install prisma generate >/dev/null
status=0
npx --no-install vitest run --config vitest.core.config.ts "$@" || status=$?
cd "$repo/apps/candidate"
npx --no-install vitest run --config vitest.core.config.ts "$@" || status=$?
cd "$repo/apps/web"
npx --no-install vitest run --config vitest.core.config.ts "$@" || status=$?
exit $status
