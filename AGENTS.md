# Instructions for coding agents

Read CLAUDE.md in this folder first: it holds the project rules and principles, and they apply to every agent.

## Tests (owner, 1 Jan 2027)

- Only K1 and the templates being authored now (K2) are current. Tests for older templates and environments are
  retired to `apps/api/test-legacy/` and `apps/candidate/test-legacy/`: kept, but not run, not counted and not
  repaired. Do not add tests there or fix one there unless the owner asks.
- Each task: run the core suite (`scripts/core-regression.sh --docker`, or with `TEST_DATABASE_URL` and `REDIS_URL`
  set) plus the test files for the area you changed, and report both.
- Before a merge batch: the current full suite (`npx vitest run` in `apps/api` on a throwaway Postgres and Redis, and
  in `apps/candidate`), never the `vitest.legacy.config.ts` runs.
- A new test for the current flow goes in `apps/api/test/` or `apps/candidate/test/`. Add it to that folder's
  `CORE-REGRESSION.txt` when it covers a flow area the list does not yet cover.
- `TEST-AUDIT.md` lists every test file's class and the known failures on head.
