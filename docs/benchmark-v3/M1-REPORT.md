# M1 report — authoring (M1-T0 checkpoint)

## 1. Identity

- Target branch `forge-v3-authoring`, remote base and verified head `7b05f2f34f8a27de084a6bb0136462fabba703f3`, local topic `codex/m1-foundation-authoring`. No milestone PR yet.
- Session 2026-12-06 Central / 2026-12-07 UTC. Brief `M1-foundation-contracts.md` SHA-256 `d31b9b290a6c729ef1316584611a48baa9a630b029d98cbcc0c03ab00787a3c4`.
- Baseline pull-request workflows: `.github/workflows/ci.yml`.

## 2. Requirements

| REQ id | Status | Task | Evidence or test |
|---|---|---|---|
| REQ-B1 | partial | M1-T0 | Target ref verified on GitHub. Draft PR and complete trace pending. |
| REQ-B2 | not done | pending | No qualifying test run. |
| REQ-B4 | partial | M1-T1 | Route, Prisma model and Vitest ID snapshots generated. |
| REQ-B5 | partial | M1-T2 | Traceability files created and verified present. |
| REQ-G3 | not done | pending | No qualifying test run. |
| REQ-T1 | not done | pending | No qualifying test run. |
| REQ-T2 | not done | pending | No qualifying test run. |
| REQ-T3 | not done | pending | No qualifying test run. |
| REQ-P2 | not done | pending | No qualifying test run. |
| REQ-E5 | not done | pending | No qualifying test run. |
| REQ-I1 | not done | pending | No qualifying test run. |
| REQ-I2 | not done | pending | No qualifying test run. |
| REQ-I3 | not done | pending | No qualifying test run. |
| REQ-I4 | not done | pending | No qualifying test run. |
| REQ-O3 | not done | pending | No qualifying test run. |

## 3. What was built, per task

M1-T0 created the requested branch exactly at the freshly fetched main commit. Anvil PR #24 read back as `MERGED` into `main` at `dab62c9fc8c8baa2b4fdb457c0184358e2c4b2a7`. Studio is the future canonical schema and untouched skill-baseline location.

### M1-T1 baseline (REQ-B4)

The real Fastify factory registers the route inventory before listening (API bootstrap `apps/api/src/app.ts:276`). The snapshot uses the installed Fastify initialization channel and collects full method/path pairs, including automatic HEAD, documentation and partner routes. It enables the local feature-gated routes. The single mocked persistence read returns an empty uploaded-profile list (`apps/api/src/templates/uploaded-profiles.ts:9`); other database access and outbound HTTP fail closed.

### M1-T2 traceability (REQ-B5)

Created TRACE.md, QUESTIONS.md, REMOVED.md and CORE-PATHS.txt. The trace starts with unverified statuses. The core inventory gains paths when product code is added.

## 4. Diff against SNAPSHOT-BASE

M1-T1 defines the baseline. It adds only the snapshot and its generator.

## 5. Tests run (exact)

Product tests run: **0**. Read-only baseline and branch commands exited 0.

```text
$ git fetch origin
From https://github.com/vasudevansundarababu-dev/adi-praxis
 * [new branch]        codex/uc1-main-authoring -> origin/codex/uc1-main-authoring
   20832382..7b05f2f3  main       -> origin/main
$ git branch forge-v3-authoring "$(git rev-parse origin/main)"
$ git push --set-upstream origin refs/heads/forge-v3-authoring:refs/heads/forge-v3-authoring
 * [new branch]        forge-v3-authoring -> forge-v3-authoring
branch 'forge-v3-authoring' set up to track 'origin/forge-v3-authoring'.
$ git ls-remote --heads origin refs/heads/forge-v3-authoring
7b05f2f34f8a27de084a6bb0136462fabba703f3	refs/heads/forge-v3-authoring
$ gh api repos/vasudevansundarababu-dev/adi-anvil/compare/7de05353f3b9029a7d775f994315fd28c6333950...main --jq .status
ahead
```

### M1-T1 capture

A disposable pgvector PostgreSQL container supplied the existing Vitest collection setup (Prisma migration only). The route-only capture then runs without a database. Vitest `list` collected identifiers; it did not execute tests.

```text
$ env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test npm_config_offline=true TEST_DATABASE_URL="$snapshot_test_url" pnpm --filter @praxis/api exec node --import tsx ../../docs/benchmark-v3/SNAPSHOT-BASE/make_snapshot.mts
REQ-B4 snapshot: 807 routes, 165 Prisma models, 2943 Vitest IDs
Exit 0
$ shasum -a 256 docs/benchmark-v3/SNAPSHOT-BASE/{routes.json,tables.txt,tests.txt}
7051bb1ad4e6ce75b84baf847080a4aa95a5f4f166f177e1b4f92638b8a97dca  docs/benchmark-v3/SNAPSHOT-BASE/routes.json
e1cd6e80e65491900aa14ac2125a970421c45f82729b92b738d9532a99f2b28d  docs/benchmark-v3/SNAPSHOT-BASE/tables.txt
4678866837674925544bd966083a6dcc8b2c4eeff6564c7e0f6d3f7d99056837  docs/benchmark-v3/SNAPSHOT-BASE/tests.txt
Exit 0
```

Earlier collection attempt without a disposable database failed at Vitest's existing Prisma setup. The initial route capture with an entirely closed database stub failed at the documented uploaded-profile boot read. These were resolved for the successful capture above.

### M1-T2 file checks

```text
$ test -s docs/benchmark-v3/TRACE.md && test -s docs/benchmark-v3/QUESTIONS.md && test -s docs/benchmark-v3/REMOVED.md && test -s docs/benchmark-v3/CORE-PATHS.txt
Exit 0
$ git diff --cached --check
Exit 0
```

No product tests for this documentation task.

## 6. Removed

None.

## 7. Not done, stubs, deviations

M1-T3 to M1-T8 remain pending. Studio owns the skill snapshot. No live product calls, deployment, paid runs, or merge. A-1 permits the existing configuration sample by filename. Its contents were not read.

## 8. Questions

Q-1 through Q-7 are in shared comms and summarized in `M1-ASSUMPTIONS.md`.

## 9. Gate checklist

Target branch and source ancestry verified. Snapshot, contracts, fixtures, archive, route parity, core lint, requirement tests, and literal tracked-name gate remain pending.
