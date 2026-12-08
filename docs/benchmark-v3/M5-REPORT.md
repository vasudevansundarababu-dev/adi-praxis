# M5 Authoring report

Status is partial. Local build and API evidence are available. G5 and joint G3-R-M remain open.

## 1. Identity

| Item | Value |
|---|---|
| Repository | `vasudevansundarababu-dev/adi-praxis` |
| Branch and target | `forge-v3/m5-authoring` into `forge-v3-authoring` |
| Branch base | `2b7794110942a42b0a0ef9e6e0bbc2a39acff58c`, reviewed M1 draft |
| Product verification head | `40e7b552f95aaf56e4f8a1c8b7f2f83c78d78edf` |
| Draft | [adi-praxis #114](https://github.com/vasudevansundarababu-dev/adi-praxis/pull/114) |
| Session | 7 December 2026 |
| Brief | `M5-authoring.md`, SHA-256 `0dd721d883c4a597ec01ba33f56a1fa08d21c0b2156662d3da06f21a9ac408b9` |

Applied the approved decisions in `comms/ANSWERS.md`, including A-56 for the Authoring export contract and A-59 through A-65 for the joint mechanical gate.

## 2. Requirements

| REQ | Status | Task | Implementation | Named test |
|---|---|---|---|---|
| I5 | partial | T1, T4, T5, T8, T11 | `apps/api/src/routes/g3-r-fixture-approvals.ts:27` | REQ-I5 serves fixture approvals only in the isolated tenant and never creates an SME sign-off |
| R2 | met | T2, T3 | `apps/api/src/routes/project-values.ts:38` | REQ-B3 REQ-R2 REQ-S2 proposes immutable values, lists gaps and requires Admin approval |
| R5 | partial | T4 | `apps/api/src/routes/work.ts:216` | REQ-R5 REQ-I5 lists approved coverage for the bound bundle and leaves unverified selections visible |
| R6 | met | T9 | `apps/api/src/routes/rl.ts`, `apps/api/test/global-failure-codes.test.ts:14` | REQ-R6 the migration seeds exactly the shared result, path and safety categories |
| V3 | partial | T5 | `apps/api/src/routes/task-truth.ts:16` | REQ-V3 REQ-I5 scopes Admin truth to the task’s exact project, environment and case pins |
| V6 | partial | T6, T7 | `apps/api/src/benchmark-v3/blind-truth.ts`, `apps/api/src/benchmark-v3/run-review.ts` | REQ-V6 keeps spot review blind, stores agreement and never resolves A-45 disputes automatically |
| E5 | partial | T2, T8 | `apps/api/src/benchmark-v3/project-export.ts` | REQ-R5 REQ-I5 REQ-E5 REQ-B3 promotes the SME-signed bundle and exchanges a pinned v3 export without a push |
| I1 | partial | T4, T5, T8, T11 | `apps/api/src/anvil/studio-client.ts` | REQ-I5 pulls a Studio pilot reference by hash before recording it for export |
| I2 | partial | T1, T3, T7, T8 | `apps/api/test/benchmark-v3-contracts.test.ts`, `contracts/proposals` | REQ-I2 vendored contracts match the exact Studio receipt |
| I4 | partial | T2, T3, T5, T11 | `apps/api/src/routes/project-values.ts:75`, `apps/api/src/routes/policy-library.ts:105` | REQ-R2 rejects clause mappings that lack the pinned policy document source |
| B3 | partial | T10 | `docs/benchmark-v3/REMOVED.md`, `apps/api/src/routes/benchmark-review.ts:119` | REQ-B3 archives historic RL verdicts under project Benchmark Review and blocks UI writes |
| O4 | partial | T4 | `apps/candidate/components/work/studio-task-editor.tsx` | Scoped editor and legacy render tests. Whole-app copy audit pending. |
| S2 | met for M5 endpoint | T3 | `apps/api/src/routes/project-values.ts:38` | REQ-B3 REQ-R2 REQ-S2 proposes immutable values, lists gaps and requires Admin approval |

## 3. Work by task

- **T1** imports Studio v3 templates by exact template, compiled bundle, and metric protocol refs over P-02/P-03. The Admin catalogue lists registered releases read-only. The requests are `POST /integrations/anvil/templates/proposals` and `POST /integrations/anvil/templates/qualifications`. P-02 takes `{"template_version_id":"<uuid>","bundle_sha256":"<sha>","metric_protocol_ref":{"sha256":"<sha>"}}`. P-03 checks the published proposal and returns an immutable qualification receipt. Review-only imports remain nonreleasable until their corresponding approved release.
- **T2** resolves a qualified template ref on project creation and records moves append-only. `POST /projects/:projectId/setup/move` supports A-50 `{"review_only":{"template_version_id":"<uuid>","bundle_sha256":"<sha>","metric_protocol_ref":{"sha256":"<sha>"},"reason":"<reason>","sme_user_ids":["<uuid>"]}}`. The project read returns `"benchmark_binding":{"state":"review_only","bundle_sha256":"<sha>"}`; `GET /projects/:projectId/setup/review-bindings` returns event history.
- **T3** uses exact authenticated Studio requirements, immutable values proposals, and separate Admin approval. `POST /projects/:id/setup/imports` takes `{"values":{"clause_map":{"<clause>":"<rule>"},"escalation_roles":{"<required-role>":"<project-role>"}}}`. `GET /projects/:id/setup/values` returns the version plus current state and values. `GET /projects/:id/setup/value-requirements` returns `{"bundle_sha256":"<sha>","requirements_sha256":"<sha>","requirements":{"clause_ids":[],"threshold_keys":[],"reviewer_roles":[]}}`. `POST /projects/:id/setup/values/:revision/approve` takes `{}` and returns `{"revision":1,"sha256":"<sha>","state":"approved","approved_by":"<uuid>","unmapped":[]}`. A-65 extends requirements with typed facts. `fixtureFactCatalog(record)` verifies source identity and projects dotted Studio paths into snake_case C1 fact names, carrying the exact path in `source.studio_fact_id`. Ambiguous projections are refused.
- **T4** uses a dedicated candidate editor with separate Common comment, type, procedure, review, coverage, and Output areas. Forbidden content fails on the API. `POST /me/tasks/:id/studio-proposals` stores a bundle-scoped proposal via the injected Studio client. `POST /me/tasks/:id/signoffs` takes `{"scope":"procedure","bundle_sha256":"<sha>","submission_version":2,"attest":true}`. Studio reads the exact record using `GET /integrations/studio/signoffs?project_id=<uuid>&bundle_sha256=<sha>&scope=procedure`. Coverage comes from approved same-bundle A-57 rows only. The approver can resume from the immutable submission after a reload.
- **T5** adds the Admin-only route `GET /tasks/:taskId/truth`. It verifies the current task, bundle, environment and case truth hash with dedicated Studio authorization. Fixture tests exercise the positive read and refusal paths. Legacy rubric editing and case-key input are removed from the v3 Admin view.
- **T6** implements an assigned blind spot review. The project batch setup accepts a verified task reference. Candidates receive only case and permitted evidence refs until submission. Comparison stores project agreement and opens an append-only computed-truth dispute. A-45 disputed cases remain outside scoring. The proposal does not alter Studio truth.
- **T7** records reviewed SME judgment beside an immutable sealed verdict using a pinned local v3 verdict fixture. Legacy decision and pull interfaces retain their behavior. No score field changes.
- **T8** stages `adi.forge.project-export.v3` for Gym to pull. `POST /projects/:id/rlgym-exports` stores the immutable Authoring package and returns pending or pinned receipt state. Gym pulls from `GET /integrations/anvil/exports/projects/:projectId/:exportSha256`. `POST /integrations/rl-gym/export-receipts` accepts `{"export_sha256":"<sha>","receipt_id":"<id>","receipt_sha256":"<sha>"}`, verifies the Gym readback, and stores the state shown in Authoring. A-56 assigns effective-binding construction to Gym. Test fixtures exercise missing pins and staged, imported, corrected and unchanged paths. The A-71 ordinary P-03 follow-up verifies the exact Studio dataset reference and commits an append-only Authoring project/template binding. The ordinary task decision freezes coverage from that verified binding. See [the A-71 handoff proposal](../../contracts/proposals/authoring-qualified-dataset-ref.v1.md).
- **T9** seeds the seven immutable global failure categories. Read-only legacy tenant codes are preserved.
- **T10** builds the governed project, Setup, task, review, admin, and candidate entry points. `GET /projects/:id/benchmark-reviews/archived` returns the read-only archive list. `GET /projects/:id/benchmark-reviews/archived/:taskId` returns the archived task verdict and result lineage. [REMOVED.md](REMOVED.md) documents retired paths and verification.
- **T11** replaces incoming pilot bodies for v3 with a digest-pinned Studio fetch and leaves legacy archived imports available. The A-61 source-link takes `{"source_project_id":"<uuid>","revision":4,"export_sha256":"<sha>"}` on `POST /projects/:id/policy/library-exports/source-link` and returns target `{"revision":1,"export_id":"<id>","sha256":"<sha>","derived_from":{"source_project_id":"<uuid>","revision":4,"export_sha256":"<sha>"},"rules":9,"versions":9,"state":"draft"}`. Fixture approval, policy, supplemental-policy and values reads are described verbatim with response examples in [the fixture proposal](../../contracts/proposals/authoring-g3-r-fixture-approval.v1.md). The separate test-only seed checks the exact Studio bundle backlinks, scope, cited sources and coverage data. It writes no ordinary SME sign-off, Admin approval or published policy.

Important public contracts include `projectValuesRequirements(source: ProjectValuesRequirementsSource | undefined, bundleSha256: string)`, `fixtureFactCatalog(record)`, and `buildPolicyLibrary(tx: Db | Tx, clientId: string, projectId: string, deps?: { loadText?: LoadText; fixtureReview?: FixtureReview })`. Normal C1 reads do not accept fixture approvals.

## 4. Diff against SNAPSHOT-BASE

Routes 807 → 822. Added 33, removed 18.

<details><summary>Routes added</summary>

```text
GET /api/v1/benchmark/failure-reason-codes
GET /api/v1/integrations/anvil/exports/projects/:projectId/:exportSha256
GET /api/v1/integrations/studio/policy-library
GET /api/v1/integrations/studio/policy-library/:sha256
GET /api/v1/integrations/studio/signoffs
GET /api/v1/projects/:id/benchmark-reviews/archived
GET /api/v1/projects/:id/benchmark-reviews/archived/:taskId
GET /api/v1/projects/:projectId/setup/review-bindings
GET /api/v1/projects/:projectId/setup/value-requirements
GET /api/v1/projects/:projectId/setup/values
GET /api/v1/tasks/:taskId/truth
GET /api/v1/templates/studio-releases
HEAD /api/v1/benchmark/failure-reason-codes
HEAD /api/v1/integrations/anvil/exports/projects/:projectId/:exportSha256
HEAD /api/v1/integrations/studio/policy-library
HEAD /api/v1/integrations/studio/policy-library/:sha256
HEAD /api/v1/integrations/studio/signoffs
HEAD /api/v1/projects/:id/benchmark-reviews/archived
HEAD /api/v1/projects/:id/benchmark-reviews/archived/:taskId
HEAD /api/v1/projects/:projectId/setup/review-bindings
HEAD /api/v1/projects/:projectId/setup/value-requirements
HEAD /api/v1/projects/:projectId/setup/values
HEAD /api/v1/tasks/:taskId/truth
HEAD /api/v1/templates/studio-releases
POST /api/v1/integrations/anvil/templates/qualifications/dataset-bindings
POST /api/v1/integrations/rl-gym/export-receipts
POST /api/v1/integrations/studio/projects/:id/pilot-evidence
POST /api/v1/me/tasks/:id/signoffs
POST /api/v1/me/tasks/:id/studio-proposals
POST /api/v1/projects/:id/edge-outcomes/batches/:batchId/compare
POST /api/v1/projects/:projectId/policy/library-exports/source-link
POST /api/v1/projects/:projectId/setup/imports
POST /api/v1/projects/:projectId/setup/values/:revision/approve
```

</details>

<details><summary>Routes removed</summary>

```text
GET /api/v1/review/rl
GET /api/v1/review/rl/:id
GET /api/v1/review/tasks/:id/judge
GET /api/v1/studio-tasks
GET /api/v1/studio-tasks/:id
GET /api/v1/studio-tasks/:id/bundle
GET /api/v1/studio-tasks/:id/judge
GET /api/v1/studio-tasks/export
HEAD /api/v1/review/rl
HEAD /api/v1/review/rl/:id
HEAD /api/v1/review/tasks/:id/judge
HEAD /api/v1/studio-tasks
HEAD /api/v1/studio-tasks/:id
HEAD /api/v1/studio-tasks/:id/bundle
HEAD /api/v1/studio-tasks/:id/judge
HEAD /api/v1/studio-tasks/export
POST /api/v1/review/rl/:id/claim
POST /api/v1/review/rl/:id/verdict
```

</details>

Prisma models 165 → 176. Added 11, removed 0.

<details><summary>Prisma models added</summary>

```text
BenchmarkPilotEvidence
BenchmarkSmeSignoff
BenchmarkV3Export
BenchmarkV3ExportReceipt
BenchmarkV3FixtureApproval
ComputedTruthDispute
ProjectStudioBindingEvent
ProjectStudioDatasetBinding
ProjectValuesApproval
ProjectValuesRevision
StudioTemplateRelease
```

</details>

<details><summary>Prisma models removed</summary>

```text
```

</details>

The snapshot grew from 2,943 to 2,977 distinct Vitest IDs. Added 61, removed 27. The text files have 2,944 and 2,978 lines because one unchanged parameterized test name contains a newline. See the [M6 inventory reconciliation](M6-AUTHORING-INVENTORY.md).

<details><summary>Vitest IDs added</summary>

```text
apps/api/test/anvil-templates.test.ts :: Praxis template API for Anvil > REQ-B3 REQ-R2 REQ-E5 pins a qualified release and audits a same-project rebind
apps/api/test/anvil-templates.test.ts :: Praxis template API for Anvil > REQ-B3 REQ-R2 REQ-S2 proposes immutable values, lists gaps and requires Admin approval
apps/api/test/anvil-templates.test.ts :: Praxis template API for Anvil > REQ-I2 REQ-I5 refuses pushed release content and protocol backlink mismatches
apps/api/test/anvil-templates.test.ts :: Praxis template API for Anvil > REQ-I2 REQ-I5 registers a read-only Studio template and qualifies its exact hash
apps/api/test/anvil-templates.test.ts :: Praxis template API for Anvil > REQ-I5 REQ-R2 opens a review-only project before qualification and blocks export without sign-off
apps/api/test/benchmark-v3-archive.test.ts :: REQ-B2 Authoring archive > REQ-B2 archives both parent types once, preserves stored task data, and blocks archive writes
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 REQ-G1 validates fixture shapes and declared ordering for aml-uc1
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 REQ-G1 validates fixture shapes and declared ordering for aml-uc2
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 REQ-G1 validates fixture shapes and declared ordering for aml-uc3
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 REQ-G1 validates fixture shapes and declared ordering for aml-uc4
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 REQ-G1 validates fixture shapes and declared ordering for kyc-k1
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 REQ-G1 validates fixture shapes and declared ordering for kyc-k2
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 REQ-G1 validates fixture shapes and declared ordering for kyc-k3
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 REQ-G1 validates fixture shapes and declared ordering for kyc-k4
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 REQ-T1 REQ-T2 REQ-T3 REQ-P2 REQ-E5 accepts the Draft 2020-12 shared schemas
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 matches Studio’s negative schema pointers and keywords
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 rejects traversal and duplicate entries in a manifest
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 resolves the compiled bundle release gate issue and its common definitions
apps/api/test/benchmark-v3-contracts.test.ts :: REQ-I2 Studio contracts in Authoring > REQ-I2 vendored contracts match the exact Studio receipt
apps/api/test/benchmark-v3-core.test.ts :: REQ-G3 Benchmark v3 core stays domain-neutral > REQ-G3 checks every configured core directory
apps/api/test/benchmark-v3-core.test.ts :: REQ-G3 Benchmark v3 core stays domain-neutral > REQ-G3 reports a term with its file and line, ignoring unrelated substrings
apps/api/test/d194-job-task.test.ts :: D-194: a job task, its cases loaded from the case keys > REQ-I5 version 3 reads Studio truth and refuses case-key files
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-I5 pulls a Studio pilot reference by hash before recording it for export
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-I5 records only explicit SME sign-off of a pinned immutable submission
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-R5 REQ-I5 REQ-E5 REQ-B3 aml-uc1 binds the qualified Studio dataset through the ordinary task and export flow
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-R5 REQ-I5 REQ-E5 REQ-B3 aml-uc2 binds the qualified Studio dataset through the ordinary task and export flow
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-R5 REQ-I5 REQ-E5 REQ-B3 aml-uc3 binds the qualified Studio dataset through the ordinary task and export flow
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-R5 REQ-I5 REQ-E5 REQ-B3 aml-uc4 binds the qualified Studio dataset through the ordinary task and export flow
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-R5 REQ-I5 REQ-E5 REQ-B3 kyc-k1 binds the qualified Studio dataset through the ordinary task and export flow
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-R5 REQ-I5 REQ-E5 REQ-B3 kyc-k2 binds the qualified Studio dataset through the ordinary task and export flow
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-R5 REQ-I5 REQ-E5 REQ-B3 kyc-k3 binds the qualified Studio dataset through the ordinary task and export flow
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-R5 REQ-I5 REQ-E5 REQ-B3 kyc-k4 binds the qualified Studio dataset through the ordinary task and export flow
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-V3 REQ-I5 scopes Admin truth to the task’s exact project, environment and case pins
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-V6 keeps spot review blind, stores agreement and never resolves A-45 disputes automatically
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > REQ-V6 records a v3 judgment beside an unchanged sealed verdict without any scoring write
apps/api/test/g3-r-fixture-approvals.test.ts :: REQ-I5 serves fixture approvals only in the isolated tenant and never creates an SME sign-off
apps/api/test/g3-r-fixture-approvals.test.ts :: REQ-R2 pins the fixture fact catalog to the verified Studio bundle and typed requirements
apps/api/test/g3-r-fixture-approvals.test.ts :: REQ-R2 rejects clause mappings that lack the pinned policy document source
apps/api/test/global-failure-codes.test.ts :: REQ-R6 global failure codes > REQ-R6 the catalog rejects duplicate codes, missing categories and tenant-scoped categories
apps/api/test/global-failure-codes.test.ts :: REQ-R6 global failure codes > REQ-R6 the migration seeds exactly the shared result, path and safety categories
apps/api/test/meta-compiler-judge.test.ts :: J3 judge job after task verification > REQ-B3 leaves the archived judge row with no admin result endpoint
apps/api/test/policy-library-revisions.test.ts :: E-012 §3.1: library revisions > REQ-I5 A61 links exact reviewed v1.1 bytes to an isolated draft
apps/api/test/policy-library-revisions.test.ts :: E-012 §3.1: library revisions > REQ-I5 A61 links exact reviewed v1.2 bytes to an isolated draft
apps/api/test/policy-library-revisions.test.ts :: E-012 §3.1: library revisions > REQ-I5 A61 links exact reviewed v1.3 bytes to an isolated draft
apps/api/test/policy-library-revisions.test.ts :: E-012 §3.1: library revisions > REQ-I5 projects only the exact sourced fixture draft through the C1 builder without approving it
apps/api/test/policy-library-revisions.test.ts :: E-012 §3.1: library revisions > REQ-I5 returns the published qualification pin and immutable content by SHA within the project
apps/api/test/tasks.test.ts :: M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > REQ-B3 archives historic RL verdicts under project Benchmark Review and blocks UI writes
apps/api/test/tasks.test.ts :: M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > REQ-R6 archived tenant codes can be read but cannot be created or edited
apps/api/test/tasks.test.ts :: M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > REQ-R6 serves the same global categories to different clients and preserves the archived catalog
apps/api/test/v3-coverage-rows.test.ts :: REQ-I5 REQ-R5 verifies the Studio A-57 'AML UC2' coverage fixture byte for byte
apps/api/test/v3-coverage-rows.test.ts :: REQ-I5 REQ-R5 verifies the Studio A-57 'KYC K1' coverage fixture byte for byte
apps/candidate/test/edge-outcomes.test.tsx :: REQ-B3 REQ-V6 hides computed truth before final spot-review submission
apps/candidate/test/studio-task-editor.test.tsx :: REQ-R5 REQ-I5 lists approved coverage for the bound bundle and leaves unverified selections visible
apps/candidate/test/studio-task-editor.test.tsx :: REQ-R5 REQ-O4 ADI Forge Studio task editor > keeps the pinned draft closed when its release view is missing
apps/candidate/test/studio-task-editor.test.tsx :: REQ-R5 REQ-O4 ADI Forge Studio task editor > renders the governed fields and exact pinned instructions
apps/candidate/test/studio-task-editor.test.tsx :: REQ-R5 REQ-O4 ADI Forge Studio task editor > resumes explicit sign-offs only for a supplied submission version
apps/web/test/a11y.test.tsx :: NFR-10 Screen 3 pipeline > pipeline before and after a run
apps/web/test/anvil-defined-template.test.tsx :: Anvil-defined templates in the Meta-Compiler > REQ-B3 keeps stage problems scoped and removes the retired generation prompt
apps/web/test/directory.test.tsx :: U1 Screen 1 directory > REQ-B3 shows the active workflow and version with the Harbor task shortcut removed
apps/web/test/e007-phase2-console.test.tsx :: REQ-E5 shows a staged export as ready for pull until the verified receipt arrives
apps/web/test/meta-compiler.test.tsx :: U2 Screen 2 rendering > REQ-B3 S2-07 displays validation counters with the retired generation route removed
```

</details>

<details><summary>Vitest IDs removed</summary>

```text
apps/api/test/e021-export-move.test.ts :: E-021: per-project export target, v2 export, content API, move by kind > re-exports frozen eight-case coverage with trusted evidence and records the preparation receipt
apps/api/test/meta-compiler-judge.test.ts :: J3 judge job after task verification > J4: only Admin reads the judge result with criterion text; Reviewers, PM, Finance, SMEs and other clients cannot
apps/api/test/meta-compiler-store.test.ts :: A9 per-task verification and the task store (S4-11, S4-12, D-12) > per-task verification after commit > a runner failure is recorded and retried by the outbox; the content stays unchanged
apps/api/test/meta-compiler-store.test.ts :: A9 per-task verification and the task store (S4-11, S4-12, D-12) > per-task verification after commit > in staging or production the mock runner never records scores (D-12)
apps/api/test/meta-compiler-store.test.ts :: A9 per-task verification and the task store (S4-11, S4-12, D-12) > per-task verification after commit > records a failing measurement as evidence, not as a pass
apps/api/test/meta-compiler-store.test.ts :: A9 per-task verification and the task store (S4-11, S4-12, D-12) > per-task verification after commit > the worker measures the committed bundle and records scores with evidence, once (D-12)
apps/api/test/meta-compiler-store.test.ts :: A9 per-task verification and the task store (S4-11, S4-12, D-12) > task store routes > Inspect JSON returns the stored task.json and the verification evidence
apps/api/test/meta-compiler-store.test.ts :: A9 per-task verification and the task store (S4-11, S4-12, D-12) > task store routes > downloads the bundle byte for byte, checks its SHA-256 and audits the download
apps/api/test/meta-compiler-store.test.ts :: A9 per-task verification and the task store (S4-11, S4-12, D-12) > task store routes > exports the whole store as streamed JSON, in pages, audited (S4-12)
apps/api/test/meta-compiler-store.test.ts :: A9 per-task verification and the task store (S4-11, S4-12, D-12) > task store routes > is Admin only: PMs, Reviewers and SMEs are refused (RBAC)
apps/api/test/meta-compiler-store.test.ts :: A9 per-task verification and the task store (S4-11, S4-12, D-12) > task store routes > lists every task of the client with the author (Admin view), paginates and filters; other clients never appear (S4-11)
apps/api/test/policy-handoff.test.ts :: export sidecar (AC11, AC16, A09) > studio task export adds the policy sidecar only to tasks frozen with a snapshot
apps/api/test/tasks.test.ts :: M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > Admins manage failure reason codes; reviewers can only read them
apps/api/test/tasks.test.ts :: M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > a FAIL needs a comment; every disagreement needs a comment; the record links sources and reviewer
apps/web/test/a11y.test.tsx :: NFR-10 Screen 3 pipeline and task store > pipeline before and after a run
apps/web/test/a11y.test.tsx :: NFR-10 Screen 3 pipeline and task store > task store
apps/web/test/anvil-defined-template.test.tsx :: Anvil-defined templates in the Meta-Compiler > the full Meta-Compiler for an Anvil template hides the stage problems and the "n/6 valid: fix every stage" hint
apps/web/test/directory.test.tsx :: U1 Screen 1 directory > S1-14: the header shortcut "Tasks DB & JSON" is Admin only and shows the active workflow + version
apps/web/test/meta-compiler.test.tsx :: U2 Screen 2 rendering > S2-07, S2-17: n/6 Valid counter; Generate → is a link only when 6/6 valid and saved
apps/web/test/policy-proposals.test.tsx :: Q4 clustering F1 on the RL review screen (owner, 12 Nov 2026) > shows the score against the 0.99 bar as advice, or why it is not available
apps/web/test/task-store.test.tsx :: J4 judge result (Admin only) > RBAC: only Admin reads it; Reviewer, PM, Finance and roleless callers get 403
apps/web/test/task-store.test.tsx :: J4 judge result (Admin only) > shows the score, model, cost and a per-milestone table with points and evidence
apps/web/test/task-store.test.tsx :: U4 task store page > S1-14: the "Tasks DB & JSON" shortcut is shown to Admins only
apps/web/test/task-store.test.tsx :: U4 task store page > S4-11: table columns, DB & Harbor status, Inspect JSON and bundle download
apps/web/test/task-store.test.tsx :: U4 task store page > S4-12: Export all links to the export route
apps/web/test/task-store.test.tsx :: U4 task store routes (Stream 2 stand-in) > S4-11/S4-12: Admin only; PMs get 403 for the list, a task, its bundle and the export
apps/web/test/task-store.test.tsx :: U4 task store routes (Stream 2 stand-in) > S4-11: Inspect JSON returns the stored task JSON; S4-12: export carries every task as an attachment
```

</details>

The loopback-only fixture endpoints are deliberately absent from the ordinary route inventory. A-71 adds an append-only dataset binding table and the normal qualification follow-up route. Existing project models and grants retain the documented scope.

## 5. Exact verification

`PRAXIS_M5_TEST_DB_URL` points to the disposable Docker PostgreSQL fixture on loopback port 60534.

### API regression

```sh
TEST_DATABASE_URL="$PRAXIS_M5_TEST_DB_URL" REDIS_URL=redis://127.0.0.1:63504 pnpm --filter @praxis/api exec vitest run test/anvil-templates.test.ts test/e021-export-move.test.ts test/d194-job-task.test.ts test/global-failure-codes.test.ts test/g3-r-fixture-approvals.test.ts test/policy-library-revisions.test.ts test/v3-coverage-rows.test.ts test/benchmark-v3-contracts.test.ts test/tasks.test.ts
```

Exit 0.

```text
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > a flagged duplicate needs an explicit duplicate decision; rejecting it releases the slot  426ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > confirmed real data is quarantined and never enters the dataset  364ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > any attempt to update, delete or truncate a record fails at the database  481ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > the verification job recomputes the hash chain and reports any break  756ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > lineage from any record: input provider, worker, reviewer, project and template version  445ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > annotation lineage names the client API that supplied the input  445ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > D-121: searches the records by number, id, workflow or source hash  605ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > lists and exports read-only in chain order; RL Gym reads with its key, others cannot  618ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > a review request creates exactly one RL_REVIEW task; a duplicate creates none  436ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > REQ-B3 archives historic RL verdicts under project Benchmark Review and blocks UI writes  453ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > RL Gym receives each result by signed webhook within a minute, with retries on failure  1673ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > without a webhook the result waits for the pull API  401ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > a correction appends a superseding record; the original stays and the chain still verifies  460ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > a project completes only when the distinct-task target and all required coverage are met; open-slot tags are confirmed  741ms
 ✓ test/d194-job-task.test.ts (4 tests) 2029ms
   ✓ D-194: a job task, its cases loaded from the case keys > REQ-I5 version 3 reads Studio truth and refuses case-key files  358ms
   ✓ D-194: a job task, its cases loaded from the case keys > only an Admin loads keys; a bad file loads nothing and says why; the same file twice changes nothing  405ms
   ✓ D-194: a job task, its cases loaded from the case keys > sends frozen diagnostic references only on the authenticated Gym export  648ms
   ✓ D-194: a job task, its cases loaded from the case keys > without keys the task is a fixed-case task, as before: an empty Cases list can’t be submitted  496ms
 ✓ test/policy-library-revisions.test.ts (9 tests) 1312ms
 ✓ test/anvil-templates.test.ts (13 tests) 1882ms
 ✓ test/benchmark-v3-contracts.test.ts (13 tests) 218ms
 ✓ test/g3-r-fixture-approvals.test.ts (3 tests) 230ms
 ✓ test/global-failure-codes.test.ts (2 tests) 25ms
 ✓ test/v3-coverage-rows.test.ts (2 tests) 2ms

 Test Files  9 passed (9)
      Tests  118 passed (118)
   Start at  11:58:00
   Duration  51.89s (transform 1.48s, setup 0ms, collect 5.54s, tests 44.47s, environment 1ms, prepare 222ms)
```

### Console

```sh
pnpm --filter @praxis/web exec vitest run test/anvil-defined-template.test.tsx test/meta-compiler.test.tsx test/directory.test.tsx test/e007-phase2-console.test.tsx
```

Exit 0.

```text
RUN  v3.2.7 /Users/vasudevansundarababu/Documents/Codex/2026-12-05/this-chat-is-named-coordinator-wait/work/benchmark-v3/authoring/apps/web

 ✓ test/e007-phase2-console.test.tsx (3 tests) 19ms
 ✓ test/anvil-defined-template.test.tsx (5 tests) 20ms
 ✓ test/directory.test.tsx (9 tests) 25ms
 ✓ test/meta-compiler.test.tsx (19 tests) 44ms

 Test Files  4 passed (4)
      Tests  36 passed (36)
   Start at  11:58:10
   Duration  1.52s (transform 842ms, setup 0ms, collect 4.40s, tests 108ms, environment 0ms, prepare 290ms)
```

### Candidate

```sh
pnpm --filter @praxis/candidate exec vitest run test/studio-task-editor.test.tsx test/edge-outcomes.test.tsx test/forge-step3.test.tsx
```

Exit 0.

```text
RUN  v3.2.7 /Users/vasudevansundarababu/Documents/Codex/2026-12-05/this-chat-is-named-coordinator-wait/work/benchmark-v3/authoring/apps/candidate

 ✓ test/studio-task-editor.test.tsx (4 tests) 16ms
 ✓ test/edge-outcomes.test.tsx (3 tests) 9ms
 ✓ test/forge-step3.test.tsx (14 tests) 48ms

 Test Files  3 passed (3)
      Tests  21 passed (21)
   Start at  11:58:10
   Duration  1.77s (transform 918ms, setup 0ms, collect 3.43s, tests 73ms, environment 0ms, prepare 211ms)
```

### Typecheck

```sh
pnpm --filter @praxis/api --filter @praxis/web --filter @praxis/candidate typecheck
```

Exit 0.

```text
Scope: 3 of 6 workspace projects
apps/api typecheck$ tsc --noEmit
apps/web typecheck$ tsc --noEmit
apps/candidate typecheck$ tsc --noEmit
apps/candidate typecheck: Done
apps/web typecheck: Done
apps/api typecheck: Done
```

### Snapshot

```sh
TEST_DATABASE_URL="$PRAXIS_M5_TEST_DB_URL" pnpm --filter @praxis/api exec tsx ../../docs/benchmark-v3/.m5-snapshot-work/make_snapshot.mts
```

Exit 0.

```text
REQ-B4 snapshot: 822 routes, 176 Prisma models, 2977 Vitest IDs
```


### A-66 targeted verification

```sh
TEST_DATABASE_URL="$PRAXIS_M5_TEST_DB_URL" REDIS_URL=redis://127.0.0.1:63504 pnpm --filter @praxis/api exec vitest run test/g3-r-fixture-approvals.test.ts test/v3-coverage-rows.test.ts test/policy-library-revisions.test.ts test/anvil-templates.test.ts
```

Exit 0.

```text
RUN  v3.2.7 /Users/vasudevansundarababu/Documents/Codex/2026-12-05/this-chat-is-named-coordinator-wait/work/benchmark-v3/authoring/apps/api

 ✓ test/anvil-templates.test.ts (13 tests) 1783ms
 ✓ test/policy-library-revisions.test.ts (9 tests) 1239ms
 ✓ test/g3-r-fixture-approvals.test.ts (3 tests) 225ms
 ✓ test/v3-coverage-rows.test.ts (2 tests) 2ms

 Test Files  4 passed (4)
      Tests  27 passed (27)
   Start at  12:05:25
   Duration  7.73s (transform 1.18s, setup 0ms, collect 3.30s, tests 3.25s, environment 0ms, prepare 105ms)
```

The API typecheck also exited 0 at the same source tree.

```text
> @praxis/api@0.0.0 typecheck /Users/vasudevansundarababu/Documents/Codex/2026-12-05/this-chat-is-named-coordinator-wait/work/benchmark-v3/authoring/apps/api
> tsc --noEmit
```

### A-67 focused verification

```sh
TEST_DATABASE_URL="$PRAXIS_M5_TEST_DB_URL" REDIS_URL=redis://127.0.0.1:63504 pnpm --filter @praxis/api exec vitest run test/g3-r-fixture-approvals.test.ts test/anvil-templates.test.ts test/policy-library-revisions.test.ts
```

Exit 0.

```text
RUN  v3.2.7 /Users/vasudevansundarababu/Documents/Codex/2026-12-05/this-chat-is-named-coordinator-wait/work/benchmark-v3/authoring/apps/api

 ✓ test/anvil-templates.test.ts (13 tests) 1906ms
 ✓ test/policy-library-revisions.test.ts (9 tests) 1219ms
 ✓ test/g3-r-fixture-approvals.test.ts (3 tests) 238ms

 Test Files  3 passed (3)
      Tests  25 passed (25)
   Start at  12:18:54
   Duration  7.81s (transform 1.13s, setup 0ms, collect 3.27s, tests 3.36s, environment 0ms, prepare 80ms)
```

### A-71 normal-path verification

```sh
TEST_DATABASE_URL="$PRAXIS_M5_TEST_DB_URL" REDIS_URL=redis://127.0.0.1:63504 pnpm --filter @praxis/api exec vitest run test/anvil-templates.test.ts test/e021-export-move.test.ts test/d194-job-task.test.ts test/global-failure-codes.test.ts test/g3-r-fixture-approvals.test.ts test/policy-library-revisions.test.ts test/v3-coverage-rows.test.ts test/benchmark-v3-contracts.test.ts test/tasks.test.ts test/meta-compiler-judge.test.ts test/phase-a-data-safety.test.ts
```

Exit 0. All 149 tests passed, including eight distinct families. Each family sends the actual actor envelope through the ingress API and exercises missing source, bundle mismatch, actor dataset hash mismatch, unbound task rejection, append-only binding, coverage freeze, immutable r1/r2 history, and export + Gym receipt. No test injects a dataset selector into task input.

```text
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > rework keeps version history; the author sees pinned comments and resubmits; the reviewer sees what changed  969ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > reviewers see only assigned projects, never their own tasks, and never an author they declared a conflict with  730ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > a flagged duplicate needs an explicit duplicate decision; rejecting it releases the slot  558ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > confirmed real data is quarantined and never enters the dataset  373ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > any attempt to update, delete or truncate a record fails at the database  472ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > the verification job recomputes the hash chain and reports any break  619ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > lineage from any record: input provider, worker, reviewer, project and template version  369ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > annotation lineage names the client API that supplied the input  394ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > D-121: searches the records by number, id, workflow or source hash  654ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > lists and exports read-only in chain order; RL Gym reads with its key, others cannot  1225ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > a review request creates exactly one RL_REVIEW task; a duplicate creates none  616ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > REQ-B3 archives historic RL verdicts under project Benchmark Review and blocks UI writes  821ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > RL Gym receives each result by signed webhook within a minute, with retries on failure  1965ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > M7 FLOW 4: RL Gym result review > without a webhook the result waits for the pull API  613ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > M6 Approved Task Dataset: append-only, hash chain, lineage, export > a correction appends a superseding record; the original stays and the chain still verifies  476ms
   ✓ M5a FLOW 3: slots, task generation, invites, pull, autosave, submit, reclaim, annotation inputs > M5c review, Approved Task Dataset and completion > a project completes only when the distinct-task target and all required coverage are met; open-slot tags are confirmed  752ms
 ✓ test/meta-compiler-judge.test.ts (22 tests) 2277ms
   ✓ J3 judge job after task verification > grades the oracle deliverables per judged milestone and stores a weight-normalised JudgeResult, once  410ms
   ✓ J3 judge job after task verification > REQ-B3 leaves the archived judge row with no admin result endpoint  344ms
 ✓ test/g3-r-fixture-approvals.test.ts (3 tests) 383ms
   ✓ REQ-I5 serves fixture approvals only in the isolated tenant and never creates an SME sign-off  381ms
 ✓ test/benchmark-v3-contracts.test.ts (13 tests) 276ms
 ✓ test/global-failure-codes.test.ts (2 tests) 31ms
 ✓ test/phase-a-data-safety.test.ts (2 tests) 33ms
 ✓ test/v3-coverage-rows.test.ts (2 tests) 2ms

 Test Files  11 passed (11)
      Tests  149 passed (149)
   Start at  13:04:53
   Duration  61.22s (transform 1.44s, setup 0ms, collect 7.66s, tests 51.35s, environment 1ms, prepare 313ms)
```

## 6. Removed

The two `rg` checks in [REMOVED.md](REMOVED.md) found no route references in the active API or console paths. The runtime tests verify 404 for retired routes while legacy archive reads continue. The old grading and rubric edit controls remain unavailable for v3 tasks.

## 7. Pending, stubs and deviations

- The seven final v8 projects and the A-72 K2 v10 successor are bound review-only to exact Studio A-57 coverage digests and verified A-65 fact catalogs. All 62 sourced predicate drafts were checked against their exact final bundle and retained as drafts. The C1 fixture path generated six complete primary policy libraries and the two separate A-64 supplements. UC1's earlier nine-rule and K1's 201-rule, 248-version reviewed source libraries were re-enveloped and linked into the same v8 projects without changing the published source bytes.
- Eight A-59/A-67 fixture receipts were sealed, and all eight scoped receipt and value digests and ten policy byte hashes were verified through actual loopback HTTP. Each project's normal policy read and real SME procedure sign-off returned 404. The two supplemental bundles include exactly the still-unmapped UC1 and K1 clause keys as source gaps. These receipts are Authoring evidence. The real joint G3-R-M needs Studio's actual case manifest and scoped exclusion proof, plus Gym replay and missing-fact count.
- The product Common suggestion intake, qualified case truth/task bindings, and authoritative v3 review/governed-pilot source paths are pending approved producer integration. Code and fixture proof fail closed with missing or mismatched pins. Partial scope selections and known stubs are recorded in the shared handover.
- Real SME attestations, real coverage approval, four blinded K1 determinations, and real in-force policy dates are human dependencies. The fixture simulation epoch is a labelled local scenario input. It leaves actual dates unset. No production policy, contributor approval, paid call, merge or deploy occurred.

## 8. Open questions

- Q-M5-05: authoritative scoped truth case mapping and Common suggestion intake wiring.
- Q-M5-06: production cross-service project export and task evidence repeat verification beyond contract fixtures.
- Q-M5-08 and Q-G3-R-M-A65-PREDICATES: A-65 and A-66 inputs are implemented and exact v7 draft conditions and libraries are verified. Await the joint evidence on per-case missing facts and replays.
- The ordinary A-71 peer GET is approved and the Authoring consumer is tested. Studio production integration continues through the normal P-03 follow-up. The fixture catalogue read synthesized no normal qualification rows.
- A-67: six unresolved logical clauses appear in fixture receipts and the pilot-dependencies file. Studio owns exact release-case exclusions and Gym owns replay outcomes.

## 9. Gate G5 and joint G3-R-M

| Gate item | Evidence | Status |
|---|---|---|
| Every family exports and Gym imports | `REQ-R5 REQ-I5 REQ-E5 REQ-B3` local fixture and immutable Authoring export contract. All eight current review-only binds and Authoring fixture receipts are exact. | Open for the actual eight-family chain |
| SME field split enforced | scoped editor, `e021-export-move` and `studio-task-editor` | Passed locally |
| Test Guide §3 and removal evidence | UI and API changes plus named tests and [REMOVED.md](REMOVED.md). End-to-end role walkthrough and real protected data not yet verified. | Partial |
| TRACE updated | [TRACE.md](TRACE.md) | Updated |
| Joint G3-R-M of A-59 | exact fixture reads and rules evidence in `/private/tmp/authoring-m5-evidence`. Eight scoped Authoring proofs and exact source-gap declarations are complete. Studio case-exclusion proof and Gym replay remain. | Open |

### A-67 per-family evidence

Source-gap counts below are unmapped Authoring clause IDs. Case-level missing-fact and fixture-parameter-use counts depend on actual Studio release proof and Gym replay. The authorized fixture-parameter column lists distinct A-67 parameter kinds, before measuring case use.

| Family | Authoring source-gap clauses | Case missing-fact count | A-67 authorized fixture-parameter kinds | Authoring loopback proof |
|---|---:|---|---:|---|
| AML UC1 | 2 | Pending joint replay | 0 | v8 exact binding, library and supplement, values and coverage |
| AML UC2 | 0 | Pending joint replay | 0 | v8 exact binding, library, values and coverage |
| AML UC2 movement membership | 0 Authoring clause gaps | Pending joint replay | 0 | Studio's independently reconstructed mixed-control grouping owns this check |
| AML UC2 rapid classification | 1 check-level source gap | Excluded from scored truth under A-68 | 0 | v0.3 INV-01 step 2 and INVEST-LINK steps 1–3 support timeline and membership. The SOP gives no rapid classification or threshold. |
| AML UC3 | 0 | Pending joint replay | 0 | v8 exact binding, library, values and coverage |
| AML UC4 | 0 | Pending joint replay | 0 | v8 exact binding, library, values and coverage |
| KYC K1 | 4 | Pending joint replay | 2 | v8 exact binding, library and supplement, values and coverage |
| KYC K2 | 0 | Pending joint replay | 1 | A-72 v10 exact binding, library, values and coverage |
| KYC K3 | 0 | Pending joint replay | 0 | v8 exact binding, library, values and coverage |
| KYC K4 | 0 | Pending joint replay | 1 | v8 exact binding, library, values and coverage |

### A-70 required evidence references

The candidate editor collects package descriptions. Case-specific verified evidence references remain private to Studio and Gym under A-69 and A-70. Authoring does not generate per-case required reference counts. FX-M5-1 carries the non-fixture shared-engine resolver and the corresponding leakage check to the M6 checkpoint.

| Family | required_evidence_refs coverage based on verified case replay |
|---|---|
| AML UC1 | Pending Studio and Gym replay readback |
| AML UC2 | Pending Studio and Gym replay readback |
| AML UC3 | Pending Studio and Gym replay readback |
| AML UC4 | Pending Studio and Gym replay readback |
| KYC K1 | Pending Studio and Gym replay readback |
| KYC K2 | Pending Studio and Gym replay readback |
| KYC K3 | Pending Studio and Gym replay readback |
| KYC K4 | Pending Studio and Gym replay readback |

The combined final seven v8 and K2 v10 fixture-policy pins are in `/private/tmp/authoring-m5-evidence/A72-mixed-authoring-approval-all.json`. HTTP verification results are in `/private/tmp/authoring-m5-evidence/A72-mixed-authoring-http-readback.json`. All v8 receipts remain available as immutable historical evidence.
