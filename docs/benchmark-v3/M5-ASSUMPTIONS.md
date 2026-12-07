# M5 Authoring assumptions

M5 starts from the reviewed M1 Authoring draft checkout. The implementation stays on a draft branch targeting `forge-v3-authoring`. A-35 and A-37 permit independent implementation while dependencies and open questions are recorded. Studio releases, Gym integration, and all tests use local fixtures.

| Task | Existing surfaces confirmed before implementation | Working assumption |
|---|---|---|
| T1–T3 | Template read: `apps/api/src/routes/benchmark.ts:219`; project serialization, load, and route registration: `apps/api/src/routes/projects.ts:52`, `:96`, `:186`. | Reuse the existing project resource and leave v1/v2 archived data intact. Create separate v3 release pins and versioned values revisions. Check the stub and API shape against the Studio lane before final wiring. |
| T4 | SME benchmark read and update: `apps/api/src/routes/benchmark.ts:228`, `:241`; SME needs submission: `:271`. | Enforce the v3 field split on the server. Preserve old revision data. |
| T5 | Task benchmark-coverage reads: `apps/api/src/routes/forge-review.ts:69`, `:76`. | Verified v3 truth is proxied from Studio for administrators. |
| T6 | Current gap and rule evidence do not establish a public v3 truth endpoint. Existing batch and review functions will be checked before implementation. | Do not return computed truth until the SME answers. |
| T7 | Candidate decisions and local transaction: `apps/api/src/routes/benchmark.ts:607`, `:744`; current integration ingress and result pull: `apps/api/src/routes/rl.ts:45`, `:80`; decisions model: `apps/api/prisma/schema.prisma:3449`; existing decision tests: `apps/api/test/rlgym-benchmark.test.ts:1001`. | Preserve legacy behavior. Verify v3 uses only decision records and the review paths do not mutate scores. |
| T8, T11 | Case-key upload: `apps/api/src/routes/forge-review.ts:127`; pilot-evidence setting and route injection: `apps/api/src/config.ts:113`, `apps/api/src/app.ts:416`; benchmark route factory: `apps/api/src/routes/benchmark.ts:217`. | Keep human-readable downloads. Require v3 machine handoffs to be versioned and checked. |
| T9 | Failure reason model: `apps/api/prisma/schema.prisma:1213`; tenant seed: `apps/api/prisma/seed.ts:43`, `:75`; tenant review and write access: `apps/api/src/routes/rl.ts:120`, `:161`, `:193`, `:196`, `:204`; test expectations: `apps/api/test/infra.test.ts:86`, `apps/api/test/tasks.test.ts:1069`. | Seed one database-enforced, global v3 catalog with the seven REQ-R6 categories. Historical tenant codes remain available to legacy review. An additive migration and a named API-side test will be new files. |
| T10 | Staff run review list/detail: `apps/api/src/routes/benchmark-review.ts:103`, `:152`; legacy review: `apps/api/src/routes/rl.ts:87`; existing failure-code screen: `apps/web/app/(console)/failure-codes/page.tsx:11`, `apps/web/components/rl/failure-codes.tsx:25`. | Fold the staff queue into Benchmark Review. Keep independent screens and remove legacy Harbor entry points only once OPEN-6 disposition is confirmed. |

## Open questions

1. Does OPEN-6 approve both recommended removals? Work on unrelated paths can proceed. Keep Harbor storage and legacy review behavior until disposition is confirmed.
2. The plan gives seven categories and no finer failure-code vocabulary. Use one initial global code per named category. Include check IDs and project values in the human review context.
3. Confirm the Studio stub/pin interface for integration and the authoritative v3 review wire format before connecting shared routes.

T9 detailed anchors before test-infrastructure changes: `apps/api/test/helpers.ts:31` is the shared database reset and will retain the migration-seeded reference catalog while clearing tenant-created codes. `apps/api/src/db.ts:6` supplies the database client for the new direct migration test.

A-38 confirms the archive is read-only. Apply the existing `ARCHIVED_SCHEMA` response convention (`apps/api/src/benchmark-v3/archive.ts:11`) to archived code writes. The Admin failure-code page (`apps/web/app/(console)/failure-codes/page.tsx:8`) and its only display component (`apps/web/components/rl/failure-codes.tsx:10`) switch to the global list so the UI offers no obsolete write controls. The legacy read remains available while OPEN-6 awaits the owner's decision.
