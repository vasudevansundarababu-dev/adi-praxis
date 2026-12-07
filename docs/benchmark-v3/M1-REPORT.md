# M1 report — authoring (M1-T0 checkpoint)

## 1. Identity

- Target branch `forge-v3-authoring`, remote base and verified head `7b05f2f34f8a27de084a6bb0136462fabba703f3`, local topic `codex/m1-foundation-authoring`. No milestone PR yet.
- Session 2026-12-06 Central / 2026-12-07 UTC. Brief `M1-foundation-contracts.md` SHA-256 `d31b9b290a6c729ef1316584611a48baa9a630b029d98cbcc0c03ab00787a3c4`.
- Baseline pull-request workflows: `.github/workflows/ci.yml`.

## 2. Requirements

| REQ id | Status | Task | Evidence or test |
|---|---|---|---|
| REQ-B1 | partial | M1-T0 | Target ref verified on GitHub. Draft PR and complete trace pending. |
| REQ-B2 | met | M1-T3 | REQ-B2 archive integration test, stored download and idempotency. |
| REQ-B4 | partial | M1-T1 | Route, Prisma model and Vitest ID snapshots generated. |
| REQ-B5 | partial | M1-T2 | Traceability files created and verified present. |
| REQ-G3 | met | M1-T7 | Two REQ-G3 deny-list tests passed. |
| REQ-T1 | not done | pending | No qualifying test run. |
| REQ-T2 | not done | pending | No qualifying test run. |
| REQ-T3 | not done | pending | No qualifying test run. |
| REQ-P2 | not done | pending | No qualifying test run. |
| REQ-E5 | not done | pending | No qualifying test run. |
| REQ-I1 | not done | pending | No qualifying test run. |
| REQ-I2 | not done | pending | No qualifying test run. |
| REQ-I3 | not done | pending | No qualifying test run. |
| REQ-I4 | not done | pending | No qualifying test run. |
| REQ-O3 | partial | M1-T7 | A-1 tracked-file check passed. Draft PR readback pending. |

## 3. What was built, per task

M1-T0 created the requested branch exactly at the freshly fetched main commit. Anvil PR #24 read back as `MERGED` into `main` at `dab62c9fc8c8baa2b4fdb457c0184358e2c4b2a7`. Studio is the future canonical schema and untouched skill-baseline location.

### M1-T1 baseline (REQ-B4)

The real Fastify factory registers the route inventory before listening (API bootstrap `apps/api/src/app.ts:276`). The snapshot uses the installed Fastify initialization channel and collects full method/path pairs, including automatic HEAD, documentation and partner routes. It enables the local feature-gated routes. The single mocked persistence read returns an empty uploaded-profile list (`apps/api/src/templates/uploaded-profiles.ts:9`); other database access and outbound HTTP fail closed.

### M1-T2 traceability (REQ-B5)

Created TRACE.md, QUESTIONS.md, REMOVED.md and CORE-PATHS.txt. The trace starts with unverified statuses. The core inventory gains paths when product code is added.

### M1-T3 archive (REQ-B2)

The two migrations add the approved status marker, then set only Template and Project status on existing rows. The archive write guard checks tenant and route ownership and runs after authorization. Stored project, template, task, dataset-record and export reads retain their existing payloads. The list screens expose Archived filters. Archived candidates see their existing draft as read-only and cannot pull fresh work. Authoring uses A-3 status-only detection and leaves post-migration project creation on its existing contract.

The archive fixture checks the following methods and paths with valid request shapes. The same routes continue to return their ordinary result for active resources.

| Method | Paths |
|---|---|
| PUT | /me/tasks/:id |
| POST | /me/projects/:id/tasks/next, /me/tasks/:id/submit |
| POST | /projects/:id/tasks/:taskId/{decision,send-back,correct}, /me/reviews/:taskId/decision |
| POST | /review/tasks/:id/{decision,stage-decision,edit} |
| POST | /projects/:id/{exports,rlgym-exports}, /legacy/projects/:id/exports |
| POST | /dataset/records/:id/corrections, /generations/:id/verifications, /templates/:id/retire |

The generic guard also applies to adjacent scoped writes that match the project, template and task prefixes. The tests exercise each explicit action above. Migration replay changes zero rows. Stored task, approval and export receipt objects remain equal. The stored export download retains its recorded SHA.

### M1-T7 domain deny-list (REQ-G3)

The test scans the new core paths in CORE-PATHS.txt, excludes fixture, data, plugin and test directories, and reports forbidden terms with file and line. A separate assertion verifies case-insensitive matching and word boundaries.

## 4. Diff against SNAPSHOT-BASE

M1-T1 defines the baseline. M1-T3 changes no method/path pairs. It adds two migrations and a shared request guard.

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

### M1-T3 archive and v2 compatibility

The command below used a freshly started disposable pgvector PostgreSQL instance. Four suites passed, 30 tests passed, zero failed or skipped.

```text
$ env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test npm_config_offline=true TEST_DATABASE_URL="$snapshot_test_url" pnpm --filter @praxis/api exec vitest run test/benchmark-v3-archive.test.ts test/phase-a-data-safety.test.ts test/e021-export-move.test.ts test/candidate-api-routes.test.ts
   ✓ E-021: per-project export target, v2 export, content API, move by kind > freezes staff coverage at approval and issues diagnostics only in the private v2 rubric  1152ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > re-exports frozen eight-case coverage with trusted evidence and records the preparation receipt  803ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > each project has its own RL Gym workspace; without one, exports go to the configured workspace  755ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-166: a v2 task goes by its own title, its open slot says what to do, and its approval checklist fits its form  528ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > approval pins every version and issues the three envelopes; the v2 export sends them unchanged, keys only in task_cases  569ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-167 (contracts-e022 addendum A1): a template control’s check goes into the approved rubric verbatim, graded by its kind under its own criterion; the others as the author chose  513ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-167: when the template sets every control and its check, the SME picks nothing for them and the approved rubric carries all four checks  511ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-171 (A2 §5): Applicable rules: published rules by identity; the agent gets id, version, locator and quote, never the author’s notes  580ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > a newer library revision the task no longer matches is a warning: the task is still sent against what it pinned  483ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > an approved record without pinned versions and envelopes (approved before they existed) is not sent, with the reason  555ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > a PM corrects a small mistake in an approved task (D-147): every check runs; a new record with its own pins and envelopes; the earlier one kept  666ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-153: a task waiting for a new case kind is not sent; the admin dataset correction is refused for a v2 record (corrected on its task page)  758ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > UC1’s two projects: one template version, Next Bank India and Next Bank US, each with its own profile, SOPs, rules and dataset, one environment, exported separately  1142ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-159: a v2 template proposed on the joint route (no evaluator mapping, no federal policies) keeps its own environment and goes the same way to export  573ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > a second form shape (UC4-like) goes the same way: no profile, tools, decision points, handoffs or decision; anchored; multi-agent  480ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > Move to the newer version: drafts carried by section key and kind; an approved task the new version needs more from goes back to its author; records kept  521ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > Move to the newer version: an approved task that still passes goes back for approval; a person approves the carried revision; its new record pins the new form  732ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-167: Move to the template’s next version with checks: the approved task goes back for approval; its new record’s rubric carries the checks; the earlier record is kept as it was  659ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-191: the approved key gives C1’s compared values as expected.outputs (task_cases only); the rubric grades C1 by the template’s check under field_match-c1 and carries no copy of it  503ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-191: Move to the version whose template checks C1: an approved task without the trigger values goes back to its author with what is missing; nothing is invented; the earlier record is kept  548ms
   ✓ E-021: per-project export target, v2 export, content API, move by kind > D-193: each case is keyed with its own scenario’s checks; another scenario’s checks are refused by name; the export orders each case by its scenario  513ms
 ✓ test/benchmark-v3-archive.test.ts (1 test) 468ms
 ✓ test/candidate-api-routes.test.ts (3 tests) 129ms
 ✓ test/phase-a-data-safety.test.ts (2 tests) 24ms

 Test Files  4 passed (4)
      Tests  30 passed (30)
   Start at  18:56:11
   Duration  20.85s (transform 1.17s, setup 0ms, collect 4.19s, tests 14.69s, environment 0ms, prepare 106ms)

Exit 0
$ pnpm --filter @praxis/api --filter @praxis/web --filter @praxis/candidate typecheck
Scope: 3 of 6 workspace projects
apps/api typecheck$ tsc --noEmit
apps/web typecheck$ tsc --noEmit
apps/candidate typecheck$ tsc --noEmit
apps/candidate typecheck: Done
apps/web typecheck: Done
apps/api typecheck: Done
Exit 0
```

The full workspace typecheck was attempted before narrowing the selection. The isolated dependency copy lacks the auxiliary mcp-replay workspace links, so that wider command could not verify the package. API and both web applications passed the focused command.

### M1-T7 deny-list and tracked-file checks

```text
$ env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test npm_config_offline=true TEST_DATABASE_URL="$snapshot_test_url" pnpm --filter @praxis/api exec vitest run test/benchmark-v3-core.test.ts
RUN  v3.2.7 /Users/vasudevansundarababu/Documents/Codex/2026-12-05/this-chat-is-named-coordinator-wait/work/benchmark-v3/authoring/apps/api

 ✓ test/benchmark-v3-core.test.ts (2 tests) 3ms

 Test Files  1 passed (1)
      Tests  2 passed (2)
   Start at  18:57:57
   Duration  1.84s (transform 26ms, setup 0ms, collect 14ms, tests 3ms, environment 0ms, prepare 36ms)
Exit 0
$ git ls-files | grep -E '(^|/)\.env($|\.)|(^|/)\.claude/' | grep -vE '\.env\.example$'
No output. grep exits 1 for no matches (A-1 pass).
```

## 6. Removed

None.

## 7. Not done, stubs, deviations

M1-T6 remains pending in Authoring. Per A-11 and A-12, wait for Studio’s exact finalized eight-folder contract receipt. Studio owns canonical contracts and route checks. No fixtures have been vendored or accepted in Authoring yet. Studio owns the skill snapshot. No live product calls, deployment, paid runs, or merge. A-1 permits the existing configuration sample by filename. Its contents were not read.

## 8. Questions

Q-1 through Q-7 are in shared comms and summarized in `M1-ASSUMPTIONS.md`.

## 9. Gate checklist

Target branch and source ancestry verified. Snapshot, contracts, fixtures, archive, route parity, core lint, requirement tests, and literal tracked-name gate remain pending.
