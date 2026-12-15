# Authoring Benchmark v3 traceability

| REQ id | milestone-task | files (path) | tests (test id) | status |
|---|---|---|---|---|
| REQ-C11 | G3a, D-61 | packages/screen-parts/src/widgets/tabs.tsx | REQ-C11 D-61 wraps the tab row and its groups on wide screens; REQ-C11 D-61 hides progress when every tab is read-only | met |
| REQ-F13 | G3a, D-61; I4 | packages/screen-parts/src/widgets/tabs.tsx, apps/candidate/components/work/v4-task-screen.tsx | REQ-F13 phone tabs and fixed bar; local I4 browser fixture opens cards, row form and the help sheet | partial |
| REQ-E02 | M5-T10 I4 | apps/api/src/benchmark-v3/v4-screen-store.ts, apps/api/prisma/migrations/20261220002200_studio_v4_screens/migration.sql | REQ-E02 stores independently versioned defaults inside Publish and checks tenant and history | met |
| REQ-E03 | M5-T10 I4 | apps/api/src/routes/templates.ts, apps/api/src/benchmark-v3/v4-screens.ts | REQ-E03 deterministic defaults and idempotent backfill in the scratch suite; eight local F1 design files | met |
| REQ-E04 | M5-T10 I4 | apps/api/src/routes/templates.ts, apps/web/app/(console)/templates/[id]/screens/page.tsx | REQ-E04 saves and approves the exact preview with actor, replay and revision guards | met |
| REQ-E05 | M5-T10 I4 | apps/api/src/routes/work.ts, apps/api/src/routes/project-setup.ts, apps/web/components/templates/v4-screens.tsx | REQ-E05 reads the same stored revision in both products; Project Setup parity render and zero-needs render | met |
| REQ-E06 | M5-T10 I4 | apps/api/src/benchmark-v3/v4-screens.ts | REQ-E06 flags declaration and draft changes and inherits an unchanged approval; published F1 walkthrough pending | partial |
| REQ-E07 | M5-T10 I4; M5-T11 I5 | apps/api/src/routes/work.ts, apps/api/src/benchmark-v3/v4-project-setup.ts | REQ-E07 task entry survives a field move; REQ-E07 attributed project fields and compatible carry-over | met |
| REQ-E08 | M5-T11 I5 | apps/api/src/routes/project-setup.ts, apps/web/components/projects/setup/v4-project-setup.tsx | REQ-E08 offers published versions to Admin and PM and renders different setup tabs | met |
| REQ-E09 | M5-T11 I5 | apps/api/src/routes/v4-project-setup.ts, apps/api/prisma/migrations/20261220002300_v4_project_setup/migration.sql | REQ-E09 confirms populated and zero-needs setup; readback and new-version carry-over; corrected declaration comparison only | partial |
| REQ-E10 | M5-T11 I5 | apps/web/components/projects/setup/v4-screen-wording.tsx, apps/candidate/components/work/v4-task-screen.tsx | REQ-E10 saves permitted wording and renders it in the assigned SME screen | met |
| REQ-E11 | M5-T11 I5 | apps/api/src/benchmark-v3/v4-project-setup.ts | REQ-E11 refuses field, kind, required mark, tab, order, procedure and scoring edits | met |
| REQ-E12 | M5-T11 I5 | apps/api/src/routes/work.ts, apps/api/src/routes/v4-project-setup.ts | REQ-E12 wording readback is distinct for two projects on one template | met |
| REQ-E13 | M5-T12 I6 | apps/api/src/routes/forge-sourcing.ts; apps/api/src/benchmark-v3/v4-project-setup.ts; apps/web/components/forge/v4-assignment.tsx | REQ-E13 adds and assigns as Admin and PM with an attributed audit; REQ-E13 checks the published SME screen; REQ-E13 common people and assignment widgets | met |
| REQ-E16 | I8 | apps/api/src/benchmark-v3/project-export.ts | I8 export gate awaits the confirmed-library reader decision | not started |
| REQ-F02 | M5-T10 I4 | apps/candidate/components/work/v4-task-screen.tsx | REQ-F02 renders the four ordered groups for empty and populated SME captures | met |
| REQ-F05 | M5-T10 I4 | apps/candidate/components/work/v4-task-screen.tsx | REQ-F05 local fixture checks current tab and focused field; model-backed help belongs to I7 | partial |
| REQ-F12 | M5-T10 I4 | apps/candidate/components/work/v4-task-screen.tsx | REQ-F12 local 360 px check on the V4 frame; wider SME rollout pending | partial |
| REQ-B04 | C4 step 2 | apps/api/src/auth/console-oidc.ts; apps/api/src/auth/sessions.ts; apps/api/src/routes/auth.ts; apps/web/middleware.ts; apps/web/app/login/page.tsx | REQ-B04 PKCE, browser logout, back-channel delivery and page guard fixtures | partial |
| REQ-B05 | C4 step 2 | apps/api/src/auth/sessions.ts; apps/api/src/auth/rbac.ts | REQ-B05 maps Authoring Admin and PM | partial |
| REQ-A05 | C4 step 2 | apps/api/src/platform/command.ts; apps/api/src/platform/audit.ts | REQ-A05 records the signed-in PM and separate SME audience | partial |
| REQ-A06 | M9-T1, D-77 Part 2 step 1 | apps/api/src/routes/v4-export.ts; apps/api/src/routes/benchmark.ts; apps/api/src/anvil/rlgym-client.ts; apps/web/components/projects/v4-export.tsx | REQ-A06 pushes committed canonical bytes, discovers saved exports, and displays the Gym receipt; REQ-A06 explains missing peer settings while preserving the saved Export | partial, scratch verification complete and build rollout pending |
| REQ-A08 | C4 step 2 | apps/api/src/config.ts | REQ-A08 refuses inherited pilot endpoints | partial |
| REQ-F01 | C4 step 2 | apps/api/src/auth/sessions.ts; apps/candidate/components/sign-in-form.tsx | REQ-F01 separate SME audience; Offline existing form fixture | partial |
| REQ-B1 | M1-T0, M1-F2 | M1-REPORT.md | Draft #113 base and head readback | met |
| REQ-B2 | M1-T3 | apps/api/src/benchmark-v3/archive.ts, apps/api/prisma/migrations/20261220000200_v3_archive_existing/ | REQ-B2 archives both parent types once, preserves stored task data, and blocks archive writes | met |
| REQ-B3 | M5-T10 | REMOVED.md, apps/api/src/routes/benchmark-review.ts, apps/web/components/forge/project-page.tsx | REQ-B3 archives historic RL verdicts under project Benchmark Review and blocks UI writes | partial |
| REQ-B4 | M1-T1 | SNAPSHOT-BASE/ | REQ-B4 snapshot capture and route regeneration | met |
| REQ-B5 | M1-T2 | TRACE.md, QUESTIONS.md, REMOVED.md, CORE-PATHS.txt | M1-T2 tracked file and path check | met |
| REQ-G1 | M1-T6, M5, M6 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 REQ-G1 validates fixture shapes and declared ordering for %s | partial |
| REQ-G3 | M1-T7 | CORE-PATHS.txt, apps/api/test/benchmark-v3-core.test.ts | REQ-G3 checks every configured core directory; REQ-G3 reports a term with its file and line | met |
| REQ-G4 | M6 | — | — | not started |
| REQ-G5 | M5, M6 | — | — | not started |
| REQ-R1 | M5 | — | — | not started |
| REQ-R2 | M1-T6, M5-T2, M5-T3 | apps/api/src/routes/project-values.ts, apps/api/src/benchmark-v3/project-values.ts | REQ-B3 REQ-R2 REQ-S2 proposes immutable values, lists gaps and requires Admin approval | met |
| REQ-R5 | M5-T4 | apps/api/src/routes/work.ts, apps/candidate/components/work/studio-task-editor.tsx | REQ-R5 REQ-I5 lists approved coverage for the bound bundle and leaves unverified selections visible | partial |
| REQ-R6 | M5-T9 | apps/api/prisma/schema.prisma, apps/api/src/routes/rl.ts | REQ-R6 the migration seeds exactly the shared result, path and safety categories | met |
| REQ-T1 | M1-T6, M5-T1, M5-T4 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 matches Studio’s negative schema pointers and keywords | partial |
| REQ-T2 | M1-T6, M5-T4 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 matches Studio’s negative schema pointers and keywords | partial |
| REQ-T3 | M1-T6, M3-T3, M5-T4 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 REQ-T1 REQ-T2 REQ-T3 REQ-P2 REQ-E5 accepts the Draft 2020-12 shared schemas | partial |
| REQ-E5 | M1-T6, M2-T10, M3-T7, M4-T5, M5-T2, M5-T8 | apps/api/src/benchmark-v3/project-dataset-binding.ts, apps/api/test/e021-export-move.test.ts | REQ-R5 REQ-I5 REQ-E5 REQ-B3 eight family ordinary task/coverage/export tests | partial |
| REQ-P2 | M1-T6 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 REQ-G1 validates fixture shapes and declared ordering for %s | met |
| REQ-V6 | M5-T6, M5-T7, M6 CF-6 | apps/api/src/benchmark-v3/blind-truth.ts, apps/api/src/benchmark-v3/run-review.ts | REQ-V6 keeps spot review blind, stores agreement and never resolves A-45 disputes automatically | partial |
| REQ-I1 | M1-T8, M2-T10, M4-T5, M5-T4, M5-T5, M5-T8, M5-T11 | SNAPSHOT-BASE/routes.json | Studio REQ-I3 client parity for 13 Authoring routes | partial |
| REQ-I2 | M1-T6 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 vendored contracts match the exact Studio receipt; REQ-I2 matches Studio’s negative schema pointers and keywords | met |
| REQ-I3 | M1-T1, M1-T8, M4-T5, M5-T8 | SNAPSHOT-BASE/routes.json | REQ-B4 route capture; Studio REQ-I3 client parity with approved A-2/E-1 exception | partial |
| REQ-I4 | M1-T3, M2-T6, M5-T2, M5-T3, M5-T5, M5-T11, G3h, M2 Rule Studio, D-87, D-88, D-89 | apps/api/test/benchmark-v3-archive.test.ts, apps/api/test/g3h-project-demographics-jd.scratch.ts, apps/api/src/routes/rule-studio.ts | REQ-B2 archive behavior; REQ-I4 verifies JD proposal replay and Keep attribution, project demographic revisions, and the assignment lock; test/rule-studio.test.ts (REQ-I4 REQ-I5 D-88 and D-89 validate draft outcomes and route judgment points to the task author) | partial |
| REQ-I5 | M3–M6, M5-T11, M2 Rule Studio, D-87, D-88, D-89 | apps/api/src/routes/g3-r-fixture-approvals.ts, apps/api/src/routes/benchmark.ts, apps/api/src/routes/rule-studio.ts | REQ-I5 serves fixture approvals only in the isolated tenant and never creates an SME sign-off; REQ-I5 accepts only the selected Setup section and its exact text digest; test/rule-studio.test.ts (REQ-I4 REQ-I5 D-88 and D-89 validate draft outcomes and route judgment points to the task author) | partial |
| REQ-S2 | M5-T3, M6 | apps/api/src/routes/project-values.ts | REQ-B3 REQ-R2 REQ-S2 proposes immutable values, lists gaps and requires Admin approval | partial |
| REQ-O1 | M1 onward; D-80 | `apps/api/src/config.ts`, `apps/api/src/forge/tutorial-video/` | `apps/api/test/tutorial-video.test.ts` (REQ-O1 D-80) | partial |
| REQ-O2 | M1 onward | — | — | not started |
| REQ-O3 | M1-T7 | M1-REPORT.md | A-1 tracked filename check | met |
| REQ-O4 | M5-T4, M6 CF-1 | apps/candidate/app/layout.tsx, apps/candidate/components/brand.tsx, apps/candidate/components/work/template-instructions.tsx | REQ-O4 active candidate brand and exact gated resource links | met |
| REQ-V3 | M5-T5, M6 CF-6 | apps/api/src/routes/task-truth.ts, apps/api/src/anvil/studio-truth-client.ts | REQ-V3 REQ-I5 scopes Admin truth to the task’s exact project, environment and case pins | partial |

## M5 carry-forward closure

M6-T4 uses the pinned local draft stack approved in A-86. The named human dependencies below refer to the matching headings in `comms/PILOT-DEPENDENCIES.md`. The owner controls the formal integrated target-branch check.

| REQ id | Implemented evidence | Closure |
|---|---|---|
| REQ-B3 | `REMOVED.md`, archive immutability tests, and the M5 full browser suite including navigation and historic export history. | M6-T4 exercises ordinary project and receipt paths on the pinned stack. Formal integrated stack depends on the owner's merge. |
| REQ-G1 | Versioned fixtures across all eight family IDs and provider-free local reads. | M6-T4 Guide gates 1–4, 7–9 require eight families. Real scenarios remain under Source and policy version decisions and A68 RAPID-MOVEMENT. |
| REQ-R5 | Dataset and approved coverage projection bound before task creation. Local draft admission still requires the exact Studio compile receipt before submission. | M6-T4 uses scoped readback for Guide gate 4. Procedure sign-off and coverage attestation is the named human dependency for actual submissions. |
| REQ-T1 | Vendored contract, exact digest and negative schema tests. | M6-T4 Guide gate 2 compiles each pinned family. Canonical model approval and Supplemental policy and template review apply to ordinary release. |
| REQ-T2 | Local schema and dependency validation and exact Studio validation receipt checks. | M6-T4 Guide gate 2 proves pinned compilation. Procedure sign-off and coverage attestation requires the assigned SME. |
| REQ-T3 | The types and result shape are checked against the scoped Authoring view and validation receipt. | M6-T4 Guide gates 2 and 3 tie the benchmark form validation to the exact qualified environment. Canonical model approval remains a pilot dependency. |
| REQ-E5 | Immutable project export, exact dataset and environment back-links, plus digest and ID verification of the receiver's reference-only receipt. | M6-T4 Guide gates 7–9 exercise receipt readback and Gym effective-binding pins. Studio release approval is the named human dependency for an ordinary export. |
| REQ-V6 | The four K1 IDs remain disputed. Readback and recheck require the current project binding; review results stay beside the sealed score. | Blind review of disputed K1 truth and FX-M5-1 private review on the ordinary shared engine. Only attributable SME agreement can close Guide gate 5. |
| REQ-I1 | API route registration, scoped request parsing and per-product interface tests. | M6-T3 skill route-parity readback and M6-T4 authenticated rehearsals cover the governed setup, release and execution calls. |
| REQ-I2 | Authoring's vendored contract check is met. The M5 report's broader integration line remains partial. | M6-T4 proves shared payload version and canonical hash agreement across the exact three pinned heads. |
| REQ-I3 | Existing registered paths and Studio readback tests include the approved A-2/E-1 exception. | M6-T3 verifies skill call paths and M6-T4 supplies persisted receipts under the authorized pins. |
| REQ-I4 | Append-only comparisons, immutable score and archive checks, plus release-scoped readbacks. | M6-T4 verifies score-adjacent review evidence. Gate 5 closes only after Blind review of disputed K1 truth. |
| REQ-I5 | M5 eight-family fixture rehearsal and reference-only receipt refusals. Candidate receipts pin the same bundle and effective binding is resolved by Gym. | M6-T4 Guide gates 7–9 cover cross-product pins; Gym and Studio close FX-M5-1 private review on the ordinary shared engine. Guide gates 5–6 retain named human dependencies. |
| REQ-S2 | Values proposal and approval invariants are tested. | Guide gate 6 requires attributable Project Values approval, including the thresholds and escalation matrix. Confirm real policy in-force dates and Review and approve each policy library. |
| REQ-O4 | M6 CF-1 corrects active candidate titles, the lockup, instructions and validation copy. | M6 browser verification covers active copy. A-90 keeps byte-preserved historical assets accessible only from the archived legacy template detail. |
| REQ-V3 | Admin truth lookup requires an exact project, bundle, environment, case and truth SHA; scoped review stays blind. | Gym and Studio close FX-M5-1 private review on the ordinary shared engine. Real Guide gate 5 closure remains under Blind review of disputed K1 truth. |

## I3 Authoring intake and Publish

| Requirement | Milestone | Files | Tests | Status |
|---|---|---|---|---|
| REQ-D07 | I3, M5-T1 | apps/api/src/benchmark-v3/v4-release-contract.ts, apps/api/src/routes/studio-v4-releases.ts | REQ-D07 Authoring computes the same digest as Studio wrote into each valid handoff; REQ-D07 a handoff carrying forbidden fields is refused | met |
| REQ-D10 | I3, M5-T1, D-77 rows 4–8 | apps/api/src/routes/studio-v4-releases.ts, apps/api/src/routes/templates.ts, apps/web/app/(console)/templates/[id]/page.tsx, apps/api/src/anvil/studio-client.ts | REQ-E01 REQ-D10 accepts two waiting versions, publishes once as the Admin, and replays the original mapping | met |
| REQ-E01 | I3, M5-T1, D-77 rows 4–8 | apps/api/src/auth/studio-release-peer.ts, apps/api/src/routes/studio-v4-releases.ts, apps/api/src/routes/templates.ts, apps/api/prisma/migrations/20261220002100_studio_v4_release/migration.sql, apps/api/prisma/migrations/20261220002500_studio_v4_fit_status/migration.sql | REQ-E01 confines the peer to release intake, receipt readback and fit intake; REQ-E01 REQ-D10 accepts two waiting versions, publishes once as the Admin, and replays the original mapping; REQ-E01 confines the peer to release intake, receipt readback and fit intake | met |
