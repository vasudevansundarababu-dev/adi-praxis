# Authoring test audit (1 Jan 2027)

Audit of `apps/api/test` and `apps/candidate/test` on `automation/v3-build` head `360c280b`, for a small core
regression suite for the current V4 flow. `apps/web` tests were not audited. Nothing was deleted, skipped or changed in
any test file: legacy tests are listed here for the owner to decide.

## Summary

| Class | Files | Tests |
|---|---|---|
| core | 23 | 211 |
| supporting | 92 | 976 |
| legacy | 112 | 961 |
| all | 227 | 2148 |

Core files by flow area: approval 2, calibration 5, export 3, project-setup 7, sme-app 3, tasks 2, template-release 1.

- **core**: exercises the current V4 flow directly: Studio v4 release intake, V4 project and Setup, tasks and
  assignment, the SME app's V4 task screen, approval, calibration labelling and writers, export to the RL Gym.
- **supporting**: current code that is not the main flow, or infrastructure (auth, users, roles, AI errors, help
  text, database helpers). `tasks.test.ts` (43 tests) is here: it exercises the shared task service on pre-V4 templates.
- **legacy**: tied to older designs: benchmark v3, golden KYC v2 and the kyc-v7/v8 fixtures, the meta-compiler,
  the old catalog import and blueprints, QA smoke and seed, the delegated pilot, and the SME app's pre-V4 editors
  (`SectionsEditor`, `ProfileEditor`, `StudioTaskEditor`). `src/benchmark-v3/` also holds the current `v4-*` modules;
  files were judged by what they exercise, not by folder.

Four core files (`projects`, `forge-step1`, `forge-d19-d20`, `forge-step2`) test routes the V4 screens use, but with
pre-V4 template fixtures. `anvil-export-client` is supporting: it backs only the older `/projects/:id/exports` route,
while V4 export goes through `v4-export.ts` and `rlgym-client`.

## Core regression suite

- Lists: `apps/api/test/CORE-REGRESSION.txt` (17 files), `apps/candidate/test/CORE-REGRESSION.txt` (4 files) and, from 2 Jan,
  `apps/web/test/CORE-REGRESSION.txt` (2 files).
  Edit the lists, not the test files.
- Config: `apps/api/vitest.core.config.ts` and `apps/candidate/vitest.core.config.ts` take the normal config and
  include only the listed files (same global setup, same one-file-at-a-time rule in the api).
- Runner: `scripts/core-regression.sh --docker` starts a throwaway `pgvector/pgvector:pg16` and `redis:7-alpine` on
  free local ports, runs `prisma generate`, the api core and the candidate core, then removes both containers. Without
  `--docker` it uses `TEST_DATABASE_URL` (the database name must be `praxis_test`) and `REDIS_URL`.
- Codex's sandbox cannot reach Docker (its A-613 full runs stopped at `prisma migrate deploy`), so the api suites,
  full or core, have to run where Docker is available, such as the coordinator's session.

## Proof on head `360c280b`

On this Mac, after `pnpm install --frozen-lockfile --offline` and `prisma generate`, with a throwaway pgvector
PostgreSQL and Redis:

| Run | Command | Result | Time |
|---|---|---|---|
| Full api | `cd apps/api && npx vitest run` | 1,850 passed, 45 failed, 7 skipped (19 of 191 files failed) | 915 s |
| Full candidate | `cd apps/candidate && npx vitest run` | 246 passed | 9 s wall |
| Core (api + candidate) | `scripts/core-regression.sh --docker` | 203 passed, 6 failed | 39 s wall, containers included |

The 45 full-run failures are the long-standing 45. The 6 core failures are 6 of them:
`projects.test.ts` "only the latest published version of a workflow can be used" (real: template versioning, below),
`forge-d19-d20.test.ts` platform pool (stale test: `criteria.notAssessed` was added on purpose in ca8f06de), and the
four `policy-library-revisions.test.ts` delegated-policy cases (legacy: the delegated pilot grant expired, below).
Until the owner decides on those, a green core run means "these 6 and no others".

**The delegated pilot grant expired today.** `src/auth/delegated-pilot.ts` sets
`EXPIRES_AT = 2027-01-01T00:00:00.000Z`, and the tests use the real clock. 10 failures
(`policy-library-revisions` ×4, `anvil-templates` ×4, `a116-delegated-pilot` ×2) come from that. They are probably
new as of today, not long-standing; the total still came to 45 on this run.

## Gaps found

- **The real V4 end-to-end tests never run.** `studio-v4-release`, `i7-task-authoring`, `i8-approve-export`,
  `m4-calibration-labelling`, `authoring-setup-sme`, `g3g-setup-documents` and others are `*.scratch.ts` files with
  their own `vitest.*-scratch.config.mts`. They only accept a scratch database on port 55442, which is the running
  build's Authoring PostgreSQL, so they were not run here and are not in the core list. No `.test.ts` file calls the
  V4 release intake, `/setup/brief` or `/v4-exports` routes. `v4-no-coverage` is the only one that goes through V4
  submit, approve and export, and it builds the export body by calling `exportedSubmission()` directly. Changing the
  scratch tests to accept a throwaway database would let the core list cover these routes; that is the owner's call.
- 30 of the 45 failures are real (below). The largest is one fault behind 28 of them: `POST /templates/:id/versions`
  copies the loaded template, including the `studioV4Release` relation added in a4dbbf69, into `template.create`. The
  route is off by default (`TEMPLATE_EDITING_ENABLED=false`) but the tests turn it on.
- `APPEND_ONLY_TABLES` in `src/jobs/grant-app-role.ts` misses 7 append-only tables, calibration ones and
  `v4_project_setup_briefs` among them, so the app role would keep UPDATE, DELETE and TRUNCATE on them.


## Rebased on 2 Jan 2027 (head `8df294d4`)

Rebased onto `8df294d4` (#192). No upstream change touched a retired file. #192 extended
`apps/api/test/policy-rule-corrections.test.ts` (a rule change published from the library screen, #113), now core.
The console gets its own short core list, `apps/web/test/CORE-REGRESSION.txt`, with the new
`d113-rule-change.test.tsx` and the V4 `i8-approve-export.test.tsx`; the runner runs it after the SME app. The rest of
`apps/web` was not audited.

| Run on the rebased branch | Result | Time |
|---|---|---|
| Core, `scripts/core-regression.sh --docker` | api 170 passed, 6 failed (the known 6); candidate 37 passed; web 11 passed | 84 s wall, containers included |
| Same core files on the base `8df294d4` | the same, the same 6 failures | 81 s wall |
| Current full api, `vitest run` | 1,098 passed, 13 failed (the known 13), 1 skipped | 327 s wall |
| Current full candidate / web | 77 passed / 497 passed | 2 s / 7 s |

## Retired tests (owner, 1 Jan 2027)

Owner's decision: only K1 and the templates being authored now (K2) are current; tests for older templates and
environments are not counted. All 112 legacy files were moved, not deleted, at the same depth:
`apps/api/test/x.test.ts` to `apps/api/test-legacy/x.test.ts` (89) and `apps/candidate/test/x.test.tsx` to
`apps/candidate/test-legacy/` (23). The default `vitest run` and `tsc` (its `include` names `test`) no longer see them.
Run them with `npx vitest run --config vitest.legacy.config.ts` in either app, with the same database setup.

- In the moved files, imports of helpers that stayed (`./helpers`, `./forge-helpers`, `./a11y` and others) now read
  `../test/...`; `apps/api/test-legacy/fixtures` is a symlink to `../test/fixtures`. No current file imports a retired
  one, so nothing had to stay behind.
- CI's `--exclude test/conversation-browser.test.ts` now names a retired file, so it no longer matches anything; the
  file is out of the default run anyway.

Proof, on a fresh throwaway pgvector PostgreSQL and Redis:

| Run | Result | Time |
|---|---|---|
| Before: api `vitest run` (everything) | 1,850 passed, 45 failed, 7 skipped | 915 s |
| After: api `vitest run` (current only) | 1,096 passed, 13 failed, 1 skipped | 424 s wall |
| After: api `vitest run --config vitest.legacy.config.ts` | 754 passed, 32 failed, 6 skipped | 644 s wall |
| Before: candidate `vitest run` | 246 passed | 9 s wall |
| After: candidate current / retired | 77 passed / 169 passed | a few seconds each |

Test by test, all 1,899 api outcomes (plus suites) match the run before the move, and the candidate totals match.
The 13 failures left in the current run are all classified below: template versioning (`projects` ×1,
`forge-step7` ×2, `tutorial-video` ×1; real), the expired pilot grant (`policy-library-revisions` ×4), the
append-only role list (`tasks` ×1; real), `infra` ×3 (needs the docker-compose services, plus one stale table-name
assumption) and the stale pool-shape test (`forge-d19-d20` ×1).


## Long-standing failures on head

Each failing test, marked legacy or real, with why.
Run: 45 failed assertions in 19 files, plus 1 suite-level error (meta-compiler-sweep). I read the failure messages in praxis-full.json and praxis-full.log and the code they point at. Nothing was re-run.

Verdicts: **real** means current code is at fault. **legacy** means an old design, a stale test, an expired one-off, or an environment that was not running.

Totals: **30 real** (3 causes) and **15 legacy**, plus the sweep suite error (environment).

#### A. Template versioning returns 500 INTERNAL: real (28 tests, 1 cause)

Cause: `POST /templates/:id/versions` in apps/api/src/routes/templates.ts. `findTemplate` now loads the template with `includePublication`, which adds the `studioV4Release` relation (commit a4dbbf69, 14 Dec 2026). The route then spreads the loaded row into `tx.template.create({ data: { ...copy, domain: undefined, ... } })`. It strips `domain` but not `studioV4Release`, so Prisma rejects the create and the route answers 500. The fix is one line: leave `studioV4Release` out of `copy`.

Impact: in production this route is closed by default (`TEMPLATE_EDITING_ENABLED=false`, D-024), and V4 templates arrive as Studio releases. It is still a regression in current code, and the test helpers turn editing on. Every test below builds a v2 with this route, so the tests fail by cascade even where their own subject is fine.

- templates.test.ts (legacy file, real cause), 7 tests: "a new version is a DRAFT copy…", "PMs keep seeing v1 until v2 is published…", "only one draft per workflow… concurrent" (500,500,500), "the version history lists every version…", "the Admin catalog shows one row per workflow…", "retire hides the workflow…", "a retired workflow can be revived as a new version".
- **projects.test.ts**, 1 test: "AC1 … only the latest published version of a workflow can be used" (expected 400, got 201). **Not a project-creation fault.** The v2 draft was never made, so v1 is still the latest published version, and `POST /projects` on v1 rightly returns 201. It passes once A is fixed.
- case-selector-slots.test.ts, 1 test: "the new version stores its case selector; a new version made in the UI keeps it".
- forge-step7.test.ts, 2 tests: "sets and clears the tutorial for every version…" (500 on /versions) and "a new version keeps the tutorial…" (undefined tutorial on the error body).
- golden-kyc.test.ts (legacy file), 3 tests: all three fail in `kycTemplates()` when it builds v2.
- meta-compiler-blueprint.test.ts (legacy file), 2 tests: "only drafts are editable…" and "a template without a blueprint can still get a new version".
- meta-compiler-deployments.test.ts (legacy file), 1 test: "redeploying a newer version keeps the studio key and URL…". The v2 create fails, so the generation call gets no id (400 VALIDATION_FAILED id).
- tutorial-video.test.ts, 1 test: "approval applies to the run version and later versions…".
- qa-smoke-app.test.ts (legacy file), 3 tests: each fails at line 128, where `PATCH /templates/${v2.id}` sends an undefined id (400) after the failed /versions call.
- qa-smoke-forge.test.ts (legacy file), 7 tests: the same failure at line 123.

#### B. Append-only grant list is missing the new tables: real (1 test)

- **tasks.test.ts**: "M6 Approved Task Dataset … any attempt to update, delete or truncate a record fails at the database". The test compares the tables that have a `*_append_only` trigger (71) with `APPEND_ONLY_TABLES` in apps/api/src/jobs/grant-app-role.ts (64).
- The list is missing CalibrationBatch, CalibrationBatchApproval, CalibrationItem, CalibrationLabel, RuleStudioSetupFix, policy_library_imports and v4_project_setup_briefs. On a deploy, the app role would keep UPDATE, DELETE and TRUNCATE on those V4 tables.
- This is a current-code fault, not a stale test. The list must be extended; the test comment names exactly this risk.

#### C. Domain-neutral core scan: real, minor (1 test)

- benchmark-v3-core.test.ts: "REQ-G3 checks every configured core directory".
- It flags the word "alert" in V4 task-authoring help text, at apps/api/src/benchmark-v3/v4-task-authoring.ts lines 108 and 155. That is current V4 code breaking the owner's domain-neutral rule.
- It also flags `aml`/`kyc` family names in task-reservation-contract.ts line 6, which is delegated-pilot code (legacy). Either change the wording or allow-list it deliberately.

#### D. Delegated pilot grant expired: legacy (10 tests, 1 cause)

All ten return `DELEGATED_PILOT_REFUSED`. apps/api/src/auth/delegated-pilot.ts hard-codes `EXPIRES_AT = 2027-01-01T00:00:00Z`, the run happened on 1 Jan 2027, and the tests do not fix the clock. The grant is a one-off that expired by design. Either retire these tests or give them a fixed `now`.

- a116-delegated-pilot.test.ts, 2 tests: "confines the dedicated internal session to explicitly marked operations" and "uses only an exact persisted review-only target…".
- anvil-templates.test.ts, 4 tests: "A200 REQ-I5 reserves once before compilation…", "REQ-I5 A176 imports periodic review Values… (kyc-k3)", "… (kyc-k4)", and "A-116 A-119 A-120 REQ-I5 labels delegated review…" (expected STUDIO_TEMPLATE_NOT_QUALIFIED).
- **policy-library-revisions.test.ts**, 4 tests: "A-137 A-141 A-154 A-155 A-174 REQ-I5 verifies exact native sources and publishes an append-only delegated policy" (first / uc1 / aml-uc… / fresh-…). They expect POLICY_FACT_PROJECTION_UNAVAILABLE from `PUT /policy/fact-catalog` under the delegated session; the gate in rbac.ts refuses first. This is not a fault in the library-revision code; the file's other tests pass. Only its pilot cases need retiring.

#### E. Stale tests: legacy (2 tests)

- **forge-d19-d20.test.ts**: "D20: the platform pool on the Assign screen lists available pool people who meet the criteria".
  - The response now has `criteria.notAssessed: []`, added on purpose in commit ca8f06de (G3h project demographics). It is built in apps/api/src/forge/pool.ts and read by the web Assign screen (assign-screen.tsx).
  - The test's `toEqual` needs updating; the code is correct.
- **infra.test.ts**: "every Prisma model has a table, and every table carries client_id" (table for ProjectDemographicsRevision).
  - The test assumes each table is named after its model. Sixteen current models, including all the V4 ones (studio_v4_releases, v4_project_setup_briefs, policy_library_imports, setup_send_backs…), use snake_case names through `@@map`. ProjectDemographicsRevision is only the first the loop hits.
  - The test is stale. Once the name check is fixed, the `client_id` part may still flag some of these tables; for example, project_demographics_revisions has no client_id. That needs an owner decision: add client_id or exempt the table.

#### F. Environment not running: legacy (2 tests + 1 suite)

- infra.test.ts: "docker compose reports Postgres, Redis, Mailpit and the GCS emulator running and healthy" (no compose postgres service) and "Mailpit and the GCS emulator answer over HTTP" (fetch failed). The run's database was not a docker-compose stack.
- meta-compiler-sweep.test.ts (suite error, 0 assertions): `beforeAll` could not reach the fake GCS at localhost:4443, then `afterAll` crashed on `app.close()` with app undefined. The file is also legacy (meta-compiler).

#### G. QA seed: legacy (1 test)

- qa-seed-projects.test.ts: "continues a half-made project…" expects `distinctTarget: 5` and got 4. This is a QA seed job on the KYC v6 template. I did not pin the exact cause. Judged legacy; it is not on the V4 path.

## Principles check

- P20 (verify before telling): every count and time above comes from runs on the named head in this audit's own
  worktree; what was not run is said (integration and scratch-database files, `web/` tests, live calls).
- P21 (nothing changed without the owner's word): the owner asked on 1 Jan 2027 to retire the old suites, and said
  only K1 and the templates being authored now count. Legacy files were moved, not deleted or skipped. Edits inside
  test files are limited to import paths in retired files and one exclusion line in one current guard test.
- P22 (no paid calls): the runs use fake transports and mock models; live providers are off in the runner.
- P24 (no browser checks on GitHub): nothing was pushed. The commit is marked `[skip ci]`; before any push, the
  target branch's workflows must be read again.
- P25 (Synthetic Bank is not a playground): every run used a throwaway local database or none; no build, pilot or
  Synthetic Bank database was touched, and the runner never sets the scratch variables that point at build ports.
- P16 (nothing written for one template or project): the runner and list name no use case, template or bank.

## Every test file

`In core list`: yes = run by the core suite; db = core, but it skips entirely without a scratch database or stack, so it is listed only as a comment. Tests = test cases collected in the full run on head (0 = not collected or not reached). `Now at` = where the file lives after the retirement (blank = unchanged).

| File | Class | Area | In core list | Tests | Now at | Reason |
|---|---|---|---|---|---|---|
| `apps/api/test/forge-step2.test.ts` | core | approval | yes | 8 |  | Tasks-tab approve/rework via /projects/:id/tasks/:id/decision (V4 route); pre-V4 fixture |
| `apps/api/test/v4-no-coverage.test.ts` | core | approval | yes | 2 |  | V4 library task submit, approve and export without coverage |
| `apps/api/test/a610-vertex-writer-errors.test.ts` | core | calibration | yes | 5 |  | Calibration writer route: redacted Vertex network error |
| `apps/api/test/calibration-point-ids.test.ts` | core | calibration | yes | 9 |  | Calibration point IDs through screen labels and Excel; batch approval |
| `apps/api/test/calibration-writer-contract.test.ts` | core | calibration | yes | 7 |  | Calibration write-up contract: corrected attempt and usage totals |
| `apps/api/test/m4-calibration-writer.test.ts` | core | calibration | yes | 1 |  | M4 calibration narrative writer (Gemini) for RL Gym peer |
| `apps/candidate/test/m4-calibration.test.tsx` | core | calibration | yes | 4 |  | M4 calibration labelling screens |
| `apps/api/test/anvil-generic-package.test.ts` | core | export | yes | 21 |  | Generic export package builder and RFC 8785 hashing |
| `apps/api/test/approved-task-export.test.ts` | core | export | yes | 3 |  | approved-task-export.v1 contract shape and hash |
| `apps/web/test/i8-approve-export.test.tsx` | core | export | db | 0 |  | Console: V4 approve and export screen |
| `apps/api/test/nb-e-rule-library-v3.test.ts` | core | project-setup | yes | 12 |  | Rule library import/approve/publish on new model (V4 export needs published library) |
| `apps/api/test/policy-library-revisions.test.ts` | core | project-setup | yes | 15 |  | Policy library revisions published and read by Studio |
| `apps/api/test/policy-rule-corrections.test.ts` | core | project-setup | yes | 2 |  | Rule notebook corrections publish; rule change published from the library (#113) |
| `apps/api/test/projects.test.ts` | core | project-setup | yes | 30 |  | Project create/draft/edit/submit routes (used by V4); pre-V4 template fixture |
| `apps/api/test/v4-screens.test.ts` | core | project-setup | yes | 8 |  | V4 screen definitions and setup entry rules (I4) |
| `apps/api/test/v4-setup-brief.test.ts` | core | project-setup | yes | 2 |  | V4 Setup brief revisions and step findings |
| `apps/web/test/d113-rule-change.test.tsx` | core | project-setup | db | 0 |  | Console: rule change published once from the library screen (#113) |
| `apps/candidate/test/i7-task-authoring.test.tsx` | core | sme-app | yes | 13 |  | I7 V4 task screen render (desktop and 360px) |
| `apps/candidate/test/v4-sme-authoring.test.tsx` | core | sme-app | yes | 17 |  | V4 SME authoring tabs, tools, rules and output |
| `apps/candidate/test/v4-task-screen.test.tsx` | core | sme-app | yes | 3 |  | V4 task screen groups, help and project wording |
| `apps/api/test/forge-d19-d20.test.ts` | core | tasks | yes | 7 |  | SME places and direct assignment (/assignments/direct, used by V4 assignment); pre-V4 fixture |
| `apps/api/test/forge-step1.test.ts` | core | tasks | yes | 22 |  | Settings, task rows and direct assignment routes used by V4; pre-V4 template fixture |
| `apps/api/test/studio-shared-release-contract.test.ts` | core | template-release | yes | 20 |  | Shared Studio release/publish contract and digests (V4 release intake) |
| `apps/api/test/ai-errors.test.ts` | supporting |  |  | 2 |  | Plain AI provider error messages (lib/ai-errors) |
| `apps/api/test/anvil-export-client.test.ts` | supporting |  |  | 7 |  | Anvil export client and Anvil-gated validator (used by /projects/:id/exports, not /v4-exports) |
| `apps/api/test/anvil-keyless.test.ts` | supporting |  |  | 16 |  | Keyless service identity for Praxis<->Anvil calls |
| `apps/api/test/auth.test.ts` | supporting |  |  | 10 |  | Internal email/password sign-in and sessions |
| `apps/api/test/authorship-controls.test.ts` | supporting |  |  | 5 |  | Human-only authoring controls (conversation authorship helpers) |
| `apps/api/test/benchmark-help-plain.test.ts` | supporting |  |  | 3 |  | Benchmark help text in plain language |
| `apps/api/test/c4-console-oidc.test.ts` | supporting |  |  | 5 |  | Console OIDC/Keycloak sign-in (PKCE, logout, role mapping) |
| `apps/api/test/candidate-access.test.ts` | supporting |  |  | 37 |  | M4a sourcing, candidate sign-in, identity, opportunity |
| `apps/api/test/candidate-api-routes.test.ts` | supporting |  |  | 3 |  | SME app proxy allowlist matches API routes (D-088) |
| `apps/api/test/command.test.ts` | supporting |  |  | 14 |  | Audit log and idempotency of state changes |
| `apps/api/test/condition-values.test.ts` | supporting |  |  | 6 |  | Policy condition values against fact catalog |
| `apps/api/test/conversation-guards.test.ts` | supporting |  |  | 5 |  | Conversation adversarial/grounding guards (reused by V4 task authoring) |
| `apps/api/test/d162-empty-catalog.test.ts` | supporting |  |  | 5 |  | Policy page: environment catalog with no facts |
| `apps/api/test/d163-manual-rule.test.ts` | supporting |  |  | 5 |  | Policy page: rule added by hand |
| `apps/api/test/d185-numbered-paragraphs.test.ts` | supporting |  |  | 3 |  | Policy extraction: one rule per numbered paragraph |
| `apps/api/test/d23-d24-paging.test.ts` | supporting |  |  | 4 |  | Search and server-side paging of projects/users |
| `apps/api/test/deploy.test.ts` | supporting |  |  | 2 |  | Runtime DB role and deploy config checks |
| `apps/api/test/drafter.test.ts` | supporting |  |  | 11 |  | Drafting source-text and interview helpers (source-text reused by V4) |
| `apps/api/test/forge-step3.test.ts` | supporting |  |  | 8 |  | Candidate app account claim and Home |
| `apps/api/test/forge-step5.test.ts` | supporting |  |  | 10 |  | Sourcing screens and recruiter pack |
| `apps/api/test/forge-step6.test.ts` | supporting |  |  | 17 |  | Candidate sign-in modes Offline/Online |
| `apps/api/test/forge-step7.test.ts` | supporting |  |  | 14 |  | Template tutorial and task-scoped help |
| `apps/api/test/forge-step9.test.ts` | supporting |  |  | 5 |  | Task selectors on Tasks list; sign-out on mode change |
| `apps/api/test/generated-jd.test.ts` | supporting |  |  | 11 |  | Generated job descriptions for projects |
| `apps/api/test/global-failure-codes.test.ts` | supporting |  |  | 2 |  | Global failure code catalog (REQ-R6) |
| `apps/api/test/help-text-plain.test.ts` | supporting |  |  | 78 |  | Help text plain and safe |
| `apps/api/test/infra.test.ts` | supporting |  |  | 8 |  | docker-compose services, migrations and seed |
| `apps/api/test/kyc-judgment-a1.test.ts` | supporting |  |  | 7 |  | Policy fact catalog and derived facts (KYC Judgment named) |
| `apps/api/test/kyc-judgment-a2.test.ts` | supporting |  |  | 6 |  | Policy jurisdiction codes and model-answer checks |
| `apps/api/test/kyc-judgment-a3.test.ts` | supporting |  |  | 7 |  | Policy review queue and US-person definition |
| `apps/api/test/kyc-judgment-a4.test.ts` | supporting |  |  | 5 |  | Policy library export (C1) valid against Studio |
| `apps/api/test/library-copy.test.ts` | supporting |  |  | 3 |  | Copy a published rule set into another project |
| `apps/api/test/live-model.test.ts` | supporting |  |  | 10 |  | Chatbot live Vertex/Gemini guards (fake client) |
| `apps/api/test/llamaextract-path-quote.test.ts` | supporting |  |  | 2 |  | LlamaExtract citation path vs quote |
| `apps/api/test/maas-assistant.test.ts` | supporting |  |  | 12 |  | Vertex MaaS open-model chatbot adapter |
| `apps/api/test/maintenance.test.ts` | supporting |  |  | 1 |  | Nightly dataset verification job |
| `apps/api/test/match-performance.test.ts` | supporting |  |  | 2 |  | Staffing match performance |
| `apps/api/test/outbox.test.ts` | supporting |  |  | 8 |  | Transactional outbox and worker |
| `apps/api/test/phase-a-data-safety.test.ts` | supporting |  |  | 2 |  | Phase A migrations additive; digest job |
| `apps/api/test/policy-adapters.test.ts` | supporting |  |  | 17 |  | Policy extraction adapters config guard |
| `apps/api/test/policy-annotations.test.ts` | supporting |  |  | 16 |  | Policy AI annotation pass |
| `apps/api/test/policy-answers-logic.test.ts` | supporting |  |  | 16 |  | Policy answers checked proposal logic |
| `apps/api/test/policy-backing.test.ts` | supporting |  |  | 10 |  | Policy quote backing |
| `apps/api/test/policy-bulk-exclude.test.ts` | supporting |  |  | 3 |  | Policy bulk exclude plan |
| `apps/api/test/policy-clauses.test.ts` | supporting |  |  | 11 |  | Policy clause conditions and fact catalog |
| `apps/api/test/policy-exclusion.test.ts` | supporting |  |  | 4 |  | Policy AI exclusion suggestions |
| `apps/api/test/policy-fact-table.test.ts` | supporting |  |  | 3 |  | Policy fact table rows |
| `apps/api/test/policy-handoff.test.ts` | supporting |  |  | 12 |  | Policy seed job and SME read-only rules |
| `apps/api/test/policy-page-d090.test.ts` | supporting |  |  | 16 |  | Policy page document details and approval route |
| `apps/api/test/policy-proposals.test.ts` | supporting |  |  | 6 |  | SME policy proposals (Wave 3) |
| `apps/api/test/policy-quote-check-strict.test.ts` | supporting |  |  | 3 |  | Strict quote check on rules |
| `apps/api/test/policy-rule-assistant.test.ts` | supporting |  |  | 8 |  | Policy rule assistant model selection/batching |
| `apps/api/test/policy-rule-check-api.test.ts` | supporting |  |  | 4 |  | Rule-check through the API |
| `apps/api/test/policy-rule-check.test.ts` | supporting |  |  | 19 |  | Rule-check package |
| `apps/api/test/policy-rule-page-d094.test.ts` | supporting |  |  | 3 |  | Open questions holding a rule back |
| `apps/api/test/policy-rules.test.ts` | supporting |  |  | 36 |  | Policy documents and rule extraction |
| `apps/api/test/policy-understanding.test.ts` | supporting |  |  | 5 |  | Policy understanding pass |
| `apps/api/test/profile-assistant-gemini.test.ts` | supporting |  |  | 4 |  | SME profile chat Gemini option |
| `apps/api/test/profile-assistant.test.ts` | supporting |  |  | 3 |  | SME profile assistant (Claude on Vertex) |
| `apps/api/test/public-help.test.ts` | supporting |  |  | 7 |  | Public page help |
| `apps/api/test/rbac.test.ts` | supporting |  |  | 79 |  | RBAC decision and middleware grid |
| `apps/api/test/rule-studio.test.ts` | supporting |  |  | 5 |  | RL Gym rule drafts and setup send-backs (Rule Studio source checks) |
| `apps/api/test/search.test.ts` | supporting |  |  | 8 |  | Console search |
| `apps/api/test/security-headers.test.ts` | supporting |  |  | 3 |  | Security headers |
| `apps/api/test/seed-terms.test.ts` | supporting |  |  | 4 |  | Approved terms seed data |
| `apps/api/test/selection.test.ts` | supporting |  |  | 35 |  | M4c selection, onboarding, assignment acceptance |
| `apps/api/test/sme-profile.test.ts` | supporting |  |  | 33 |  | M4b SME profile conversation |
| `apps/api/test/source-text.test.ts` | supporting |  |  | 3 |  | Policy source_text verbatim passage |
| `apps/api/test/staffing.test.ts` | supporting |  |  | 30 |  | M3 matching and staffing |
| `apps/api/test/storage.test.ts` | supporting |  |  | 1 |  | GCS storage without per-object ACLs |
| `apps/api/test/suitability-gemini.test.ts` | supporting |  |  | 3 |  | Suitability assessment Gemini option |
| `apps/api/test/supply-a.test.ts` | supporting |  |  | 19 |  | M10a SME supply partners/requisitions (flagged) |
| `apps/api/test/supply-b.test.ts` | supporting |  |  | 12 |  | M10b guidelines/certification (flagged) |
| `apps/api/test/supply-c.test.ts` | supporting |  |  | 10 |  | M10c payments (flagged) |
| `apps/api/test/support-authoring.test.ts` | supporting |  |  | 6 |  | Help bot authoring knowledge |
| `apps/api/test/support-policy-help.test.ts` | supporting |  |  | 7 |  | Policy page help |
| `apps/api/test/support-sme-limits.test.ts` | supporting |  |  | 1 |  | SME help on agent limits |
| `apps/api/test/support.test.ts` | supporting |  |  | 6 |  | Support bot |
| `apps/api/test/synthetic-scan.test.ts` | supporting |  |  | 7 |  | Synthetic-data scan |
| `apps/api/test/tasks.test.ts` | supporting |  |  | 43 |  | Shared task service (slots, generation, pull, submit) on pre-V4 templates; old RL Gym results |
| `apps/api/test/templates-read-only.test.ts` | supporting |  |  | 2 |  | Template editing closed; templates come from Studio releases |
| `apps/api/test/tester-api-contract.test.ts` | supporting |  |  | 15 |  | API error/contract tester reports |
| `apps/api/test/tester-profile-corrections.test.ts` | supporting |  |  | 5 |  | Profile correction privacy |
| `apps/api/test/tutorial-video.test.ts` | supporting |  |  | 25 |  | Tutorial video generation |
| `apps/api/test/user-passwords.test.ts` | supporting |  |  | 7 |  | Temporary passwords and first sign-in change |
| `apps/candidate/test/forge-step3.test.tsx` | supporting |  |  | 14 |  | SME Home task list and Before you start |
| `apps/candidate/test/forge-step6.test.tsx` | supporting |  |  | 9 |  | Sign-in form variants and passwords |
| `apps/candidate/test/forge-step7.test.tsx` | supporting |  |  | 8 |  | Tutorial card and Help drawer (task aids) |
| `apps/candidate/test/help-d15.test.tsx` | supporting |  |  | 4 |  | Help never takes down the task page |
| `apps/candidate/test/proxy-allowlist.test.ts` | supporting |  |  | 2 |  | SME app proxy allowlist |
| `apps/candidate/test/site-help.test.ts` | supporting |  |  | 2 |  | Site-wide Help panel |
| `apps/candidate/test/support-bot.test.tsx` | supporting |  |  | 1 |  | Help button on SME screens |
| `apps/api/test/a116-delegated-pilot.test.ts` | legacy |  |  | 8 | `apps/api/test-legacy/a116-delegated-pilot.test.ts` | Delegated pilot grant (A-116/A-120 REQ-I5) one-off |
| `apps/api/test/a241-owner-password.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/a241-owner-password.test.ts` | Pilot UC1 owner enrollment/password one-off (A241) |
| `apps/api/test/anvil-joint-template.test.ts` | legacy |  |  | 8 | `apps/api/test-legacy/anvil-joint-template.test.ts` | Joint template proposals via /integrations/anvil; replaced by Studio V4 release intake |
| `apps/api/test/anvil-project-policy.test.ts` | legacy |  |  | 9 | `apps/api/test-legacy/anvil-project-policy.test.ts` | Anvil project-policy manifest from rule sets and KYC records (pre-V4 Anvil) |
| `apps/api/test/anvil-templates.test.ts` | legacy |  |  | 20 | `apps/api/test-legacy/anvil-templates.test.ts` | Studio v3 release registration, benchmark-v3 project export/values; replaced by V4 release |
| `apps/api/test/benchmark-v3-archive.test.ts` | legacy |  |  | 1 | `apps/api/test-legacy/benchmark-v3-archive.test.ts` | Benchmark v3 archive (REQ-B2); replaced by V4 |
| `apps/api/test/benchmark-v3-contracts.test.ts` | legacy |  |  | 13 | `apps/api/test-legacy/benchmark-v3-contracts.test.ts` | Benchmark v3 vendored Studio contracts (REQ-I2); replaced by V4 shared release contract |
| `apps/api/test/benchmark-v3-core.test.ts` | legacy |  |  | 2 | `apps/api/test-legacy/benchmark-v3-core.test.ts` | Benchmark v3 domain-neutral core scan (REQ-G3) |
| `apps/api/test/case-selector-slots.test.ts` | legacy |  |  | 6 | `apps/api/test-legacy/case-selector-slots.test.ts` | Case selector slots on Anvil-proposed KYC templates (pre-V4) |
| `apps/api/test/catalog-blueprints.test.ts` | legacy |  |  | 18 | `apps/api/test-legacy/catalog-blueprints.test.ts` | Old catalog mockup blueprints (C4 S1-17) |
| `apps/api/test/catalog-import.test.ts` | legacy |  |  | 6 | `apps/api/test-legacy/catalog-import.test.ts` | Old catalog-import job (J5) |
| `apps/api/test/catalog-v2.test.ts` | legacy |  |  | 19 | `apps/api/test-legacy/catalog-v2.test.ts` | Old catalog-v2 dry run/apply and Taskflow import |
| `apps/api/test/conversation-browser.test.ts` | legacy |  |  | 1 | `apps/api/test-legacy/conversation-browser.test.ts` | M9 conversational drafting (browser path); replaced by V4 task authoring drafts |
| `apps/api/test/conversation.test.ts` | legacy |  |  | 24 | `apps/api/test-legacy/conversation.test.ts` | M9 memory-backed conversational authoring; replaced by V4 task authoring |
| `apps/api/test/coverage-environment.test.ts` | legacy |  |  | 2 | `apps/api/test-legacy/coverage-environment.test.ts` | Coverage check by environment map for KYC Judgment/Golden KYC |
| `apps/api/test/d18-revalidation.test.ts` | legacy |  |  | 5 | `apps/api/test-legacy/d18-revalidation.test.ts` | Revalidation at approval on /review/tasks and /projects/:id/exports (pre-V4 checks) |
| `apps/api/test/d186-sop-file.test.ts` | legacy |  |  | 3 | `apps/api/test-legacy/d186-sop-file.test.ts` | Pre-V4 Setup SOP file import (/setup/sops); V4 uses setup/documents and brief |
| `apps/api/test/d194-job-task.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/d194-job-task.test.ts` | Job task with case keys, Studio v3 truth |
| `apps/api/test/d197-uc2-uc4-shapes.test.ts` | legacy |  |  | 2 | `apps/api/test-legacy/d197-uc2-uc4-shapes.test.ts` | UC2-UC4 key shapes on v3 content envelopes |
| `apps/api/test/d198-case-scripts.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/d198-case-scripts.test.ts` | Case scripts / time layer for job tasks (Studio v6 dataset, pre-V4) |
| `apps/api/test/d198-key-parts.test.ts` | legacy |  |  | 1 | `apps/api/test-legacy/d198-key-parts.test.ts` | Export key parts for UC1-UC4 graders (v3 envelopes) |
| `apps/api/test/d198-studio-route.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/d198-studio-route.test.ts` | Studio case-scripts route client (pre-V4 job tasks) |
| `apps/api/test/drafting.test.ts` | legacy |  |  | 12 | `apps/api/test-legacy/drafting.test.ts` | M9 W00 drafting ways to start; replaced by V4 task authoring drafts |
| `apps/api/test/e021-edge-cases.test.ts` | legacy |  |  | 2 | `apps/api/test-legacy/e021-edge-cases.test.ts` | E-022 edge-case requests and Studio dataset versions (pre-V4) |
| `apps/api/test/e021-export-move.test.ts` | legacy |  |  | 36 | `apps/api/test-legacy/e021-export-move.test.ts` | E-021 v2 export, content API and move by kind; replaced by V4 export |
| `apps/api/test/e021-project-setup.test.ts` | legacy |  |  | 13 | `apps/api/test-legacy/e021-project-setup.test.ts` | E-021 v2 form project setup; replaced by V4 Setup brief |
| `apps/api/test/e021-task-forms.test.ts` | legacy |  |  | 7 | `apps/api/test-legacy/e021-task-forms.test.ts` | E-021 v2 task forms; replaced by V4 task screens |
| `apps/api/test/e027-document-draft.test.ts` | legacy |  |  | 35 | `apps/api/test-legacy/e027-document-draft.test.ts` | E-027 Author with AI on pre-V4 forms (author module reused by V4 drafts) |
| `apps/api/test/e030-design-import.test.ts` | legacy |  |  | 11 | `apps/api/test-legacy/e030-design-import.test.ts` | Pre-V4 Setup import from design |
| `apps/api/test/field-coach.test.ts` | legacy |  |  | 5 | `apps/api/test-legacy/field-coach.test.ts` | Field coach help on pre-V4 SME forms |
| `apps/api/test/field-suggestions-batching.test.ts` | legacy |  |  | 5 | `apps/api/test-legacy/field-suggestions-batching.test.ts` | Field suggestions batching for pre-V4 forms (D31) |
| `apps/api/test/field-suggestions-tools.test.ts` | legacy |  |  | 3 | `apps/api/test-legacy/field-suggestions-tools.test.ts` | Field suggestions S5 tools for pre-V4 forms |
| `apps/api/test/field-suggestions.test.ts` | legacy |  |  | 8 | `apps/api/test-legacy/field-suggestions.test.ts` | Field suggestions routes for pre-V4 task forms |
| `apps/api/test/forge-step4.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/forge-step4.test.ts` | Export eligibility on /projects/:id/exports; V4 uses /v4-exports readiness |
| `apps/api/test/g3-r-fixture-approvals.test.ts` | legacy |  |  | 3 | `apps/api/test-legacy/g3-r-fixture-approvals.test.ts` | Benchmark-v3 fixture approvals (REQ-I5/R2 pilot) |
| `apps/api/test/golden-kyc.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/golden-kyc.test.ts` | Golden KYC full cycle on KYC template v2 |
| `apps/api/test/golden-marketing.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/golden-marketing.test.ts` | Golden Marketing Task2 full cycle on Anvil-proposed workflow |
| `apps/api/test/harbor-bundle.test.ts` | legacy |  |  | 10 | `apps/api/test-legacy/harbor-bundle.test.ts` | Harbor bundle (C3), meta-compiler era |
| `apps/api/test/k1-pilot-workbook.test.ts` | legacy |  |  | 5 | `apps/api/test-legacy/k1-pilot-workbook.test.ts` | K1 pilot workbook normalisation (A-157 REQ-I5) |
| `apps/api/test/kyc-judgment-a5-c1-identity.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/kyc-judgment-a5-c1-identity.test.ts` | S4 rule picker C1-identity citations on pre-V4 forms |
| `apps/api/test/kyc-judgment-import.test.ts` | legacy |  |  | 2 | `apps/api/test-legacy/kyc-judgment-import.test.ts` | KYC Judgment v1 template import via Anvil proposals |
| `apps/api/test/kyc-judgment-rubric-defaults.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/kyc-judgment-rubric-defaults.test.ts` | KYC Judgment rubric defaults (pre-V4 S7 rubric) |
| `apps/api/test/kyc-judgment-test-project.test.ts` | legacy |  |  | 5 | `apps/api/test-legacy/kyc-judgment-test-project.test.ts` | KYC Judgment v1 test-only project job |
| `apps/api/test/kyc-reusable-template.test.ts` | legacy |  |  | 6 | `apps/api/test-legacy/kyc-reusable-template.test.ts` | Corrected reusable KYC template via Anvil proposals |
| `apps/api/test/kyc-v7-selector.test.ts` | legacy |  |  | 10 | `apps/api/test-legacy/kyc-v7-selector.test.ts` | KYC v7 case selector |
| `apps/api/test/kyc-v8-successor.test.ts` | legacy |  |  | 10 | `apps/api/test-legacy/kyc-v8-successor.test.ts` | KYC v8 successor job |
| `apps/api/test/kyc-v8-tin-exclusion.test.ts` | legacy |  |  | 6 | `apps/api/test-legacy/kyc-v8-tin-exclusion.test.ts` | KYC v8 pending-TIN exclusion job |
| `apps/api/test/kyc-v8-tool-binding.test.ts` | legacy |  |  | 9 | `apps/api/test-legacy/kyc-v8-tool-binding.test.ts` | KYC v8 tool-binding correction job |
| `apps/api/test/meta-compiler-assistant.test.ts` | legacy |  |  | 9 | `apps/api/test-legacy/meta-compiler-assistant.test.ts` | Meta-compiler presets/propose-field; templates now from Studio |
| `apps/api/test/meta-compiler-blueprint.test.ts` | legacy |  |  | 13 | `apps/api/test-legacy/meta-compiler-blueprint.test.ts` | Meta-compiler blueprint/UISpec; replaced by Studio templates |
| `apps/api/test/meta-compiler-config.test.ts` | legacy |  |  | 5 | `apps/api/test-legacy/meta-compiler-config.test.ts` | Meta-compiler configuration |
| `apps/api/test/meta-compiler-deployments.test.ts` | legacy |  |  | 6 | `apps/api/test-legacy/meta-compiler-deployments.test.ts` | Meta-compiler studio deployments |
| `apps/api/test/meta-compiler-directory.test.ts` | legacy |  |  | 6 | `apps/api/test-legacy/meta-compiler-directory.test.ts` | Meta-compiler templates directory |
| `apps/api/test/meta-compiler-drafter.test.ts` | legacy |  |  | 10 | `apps/api/test-legacy/meta-compiler-drafter.test.ts` | Meta-compiler ContentDrafter (drafter module still used by calibration writer) |
| `apps/api/test/meta-compiler-generation.test.ts` | legacy |  |  | 13 | `apps/api/test-legacy/meta-compiler-generation.test.ts` | Meta-compiler generation runs |
| `apps/api/test/meta-compiler-judge.test.ts` | legacy |  |  | 22 | `apps/api/test-legacy/meta-compiler-judge.test.ts` | Meta-compiler judge files |
| `apps/api/test/meta-compiler-schema.test.ts` | legacy |  |  | 3 | `apps/api/test-legacy/meta-compiler-schema.test.ts` | Meta-compiler schema |
| `apps/api/test/meta-compiler-studio.test.ts` | legacy |  |  | 8 | `apps/api/test-legacy/meta-compiler-studio.test.ts` | Meta-compiler candidate studio |
| `apps/api/test/meta-compiler-sweep.test.ts` | legacy |  |  | 1 | `apps/api/test-legacy/meta-compiler-sweep.test.ts` | Meta-compiler bundle sweep |
| `apps/api/test/meta-compiler-test-setup.test.ts` | legacy |  |  | 5 | `apps/api/test-legacy/meta-compiler-test-setup.test.ts` | Meta-compiler test setup |
| `apps/api/test/meta-compiler-verification.test.ts` | legacy |  |  | 14 | `apps/api/test-legacy/meta-compiler-verification.test.ts` | Meta-compiler Harbor verification runs |
| `apps/api/test/one-task-all-types.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/one-task-all-types.test.ts` | One task for all types on Anvil-proposed template; rlgym-export v1 |
| `apps/api/test/policy-id-map.test.ts` | legacy |  |  | 5 | `apps/api/test-legacy/policy-id-map.test.ts` | D-056 policy id map for golden-kyc-openenv v8 |
| `apps/api/test/policy-retrieval.test.ts` | legacy |  |  | 1 | `apps/api/test-legacy/policy-retrieval.test.ts` | Policy retrieval for pre-V4 conversation authoring |
| `apps/api/test/qa-seed-projects.test.ts` | legacy |  |  | 7 | `apps/api/test-legacy/qa-seed-projects.test.ts` | QA seed projects job (KYC v6) |
| `apps/api/test/qa-smoke-app.test.ts` | legacy |  |  | 3 | `apps/api/test-legacy/qa-smoke-app.test.ts` | QA smoke journey in-process |
| `apps/api/test/qa-smoke-forge.test.ts` | legacy |  |  | 7 | `apps/api/test-legacy/qa-smoke-forge.test.ts` | QA smoke new-flow pass |
| `apps/api/test/qa-smoke.test.ts` | legacy |  |  | 14 | `apps/api/test-legacy/qa-smoke.test.ts` | QA smoke orchestration (KYC v6) |
| `apps/api/test/qa-template-cleanup.test.ts` | legacy |  |  | 3 | `apps/api/test-legacy/qa-template-cleanup.test.ts` | QA template cleanup job |
| `apps/api/test/qa-users.test.ts` | legacy |  |  | 15 | `apps/api/test-legacy/qa-users.test.ts` | QA seed of SMEs and Reviewers |
| `apps/api/test/review-stages.test.ts` | legacy |  |  | 13 | `apps/api/test-legacy/review-stages.test.ts` | Wave 2 SME->Expert->PM /review/tasks route; V4 approves on Tasks tab decision |
| `apps/api/test/rlgym-benchmark-review.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/rlgym-benchmark-review.test.ts` | Legacy RL Gym benchmark review via /legacy/projects |
| `apps/api/test/rlgym-benchmark.test.ts` | legacy |  |  | 30 | `apps/api/test-legacy/rlgym-benchmark.test.ts` | Studio edge cases and old RL Gym benchmark integration (kyc-v8 fixtures) |
| `apps/api/test/rlgym-project-export.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/rlgym-project-export.test.ts` | Project export via /legacy/projects exports; replaced by /v4-exports |
| `apps/api/test/rlgym-sme-needs.test.ts` | legacy |  |  | 4 | `apps/api/test-legacy/rlgym-sme-needs.test.ts` | SME needs via /legacy/projects routes |
| `apps/api/test/rlgym-task-packages.test.ts` | legacy |  |  | 13 | `apps/api/test-legacy/rlgym-task-packages.test.ts` | authored-task-package.v1 on kyc-v8 fixtures (package route still mounted) |
| `apps/api/test/rubric-derive.test.ts` | legacy |  |  | 18 | `apps/api/test-legacy/rubric-derive.test.ts` | Template rubric S7 derivation (pre-V4 forms) |
| `apps/api/test/rubric-recommendations.test.ts` | legacy |  |  | 15 | `apps/api/test-legacy/rubric-recommendations.test.ts` | Rubric recommendations on pre-V4 task forms |
| `apps/api/test/rubric-weight-total.test.ts` | legacy |  |  | 3 | `apps/api/test-legacy/rubric-weight-total.test.ts` | S7 weight total on Golden KYC v6 |
| `apps/api/test/rule-picker-clauses.test.ts` | legacy |  |  | 6 | `apps/api/test-legacy/rule-picker-clauses.test.ts` | S4 rule picker citations (pre-V4 forms) |
| `apps/api/test/run-reviews-waiting.test.ts` | legacy |  |  | 2 | `apps/api/test-legacy/run-reviews-waiting.test.ts` | Waiting RL Gym run-review batches (benchmark v3) |
| `apps/api/test/step-tools.test.ts` | legacy |  |  | 10 | `apps/api/test-legacy/step-tools.test.ts` | S5 step tool guide/translation (pre-V4 forms) |
| `apps/api/test/task-integrity.test.ts` | legacy |  |  | 9 | `apps/api/test-legacy/task-integrity.test.ts` | Task checks on frozen snapshot and rlgym-export receipt (pre-V4) |
| `apps/api/test/taskflow.test.ts` | legacy |  |  | 13 | `apps/api/test-legacy/taskflow.test.ts` | Taskflow.xlsx import into old catalog |
| `apps/api/test/template-move-logic.test.ts` | legacy |  |  | 6 | `apps/api/test-legacy/template-move-logic.test.ts` | Joint-template move v4->v6 (older template versions, D-131) |
| `apps/api/test/template-profiles.test.ts` | legacy |  |  | 40 | `apps/api/test-legacy/template-profiles.test.ts` | Wave 1-3 template profiles |
| `apps/api/test/templates.test.ts` | legacy |  |  | 29 | `apps/api/test-legacy/templates.test.ts` | M1 in-Authoring template catalog editor; now read-only |
| `apps/api/test/uc2-public-policy-source.test.ts` | legacy |  |  | 10 | `apps/api/test-legacy/uc2-public-policy-source.test.ts` | UC2 public policy source pilot (A161 REQ-I5) |
| `apps/api/test/v3-coverage-rows.test.ts` | legacy |  |  | 2 | `apps/api/test-legacy/v3-coverage-rows.test.ts` | Benchmark-v3 coverage rows projection (0 tests counted) |
| `apps/candidate/test/a11y.test.tsx` | legacy |  |  | 3 | `apps/candidate/test-legacy/a11y.test.tsx` | Meta-compiler studio Screen 4 accessibility |
| `apps/candidate/test/case-selector-field.test.tsx` | legacy |  |  | 3 | `apps/candidate/test-legacy/case-selector-field.test.tsx` | Case-selector field on pre-V4 profile form |
| `apps/candidate/test/clause-notes.test.tsx` | legacy |  |  | 2 | `apps/candidate/test-legacy/clause-notes.test.tsx` | S4 clause notes on pre-V4 form |
| `apps/candidate/test/d164-check-without-similarity.test.tsx` | legacy |  |  | 2 | `apps/candidate/test-legacy/d164-check-without-similarity.test.tsx` | Pre-V4 submit panel check note |
| `apps/candidate/test/d198-case-timeline.test.tsx` | legacy |  |  | 6 | `apps/candidate/test-legacy/d198-case-timeline.test.tsx` | Cases tab time layer on pre-V4 sections editor |
| `apps/candidate/test/e021-sections-editor.test.tsx` | legacy |  |  | 39 | `apps/candidate/test-legacy/e021-sections-editor.test.tsx` | E-021 sections editor; replaced by V4 task screen |
| `apps/candidate/test/e027-document-draft.test.tsx` | legacy |  |  | 11 | `apps/candidate/test-legacy/e027-document-draft.test.tsx` | E-027 document draft on pre-V4 sections editor |
| `apps/candidate/test/edge-outcomes.test.tsx` | legacy |  |  | 3 | `apps/candidate/test-legacy/edge-outcomes.test.tsx` | Edge-case outcomes / truth spot review (benchmark v3) |
| `apps/candidate/test/family-picker.test.tsx` | legacy |  |  | 3 | `apps/candidate/test-legacy/family-picker.test.tsx` | Edge-case family picker (benchmark fields) |
| `apps/candidate/test/field-coach.test.tsx` | legacy |  |  | 1 | `apps/candidate/test-legacy/field-coach.test.tsx` | Field coach on pre-V4 SME form |
| `apps/candidate/test/field-suggestions.test.tsx` | legacy |  |  | 8 | `apps/candidate/test-legacy/field-suggestions.test.tsx` | Field suggestions on pre-V4 form |
| `apps/candidate/test/policy-proposals.test.tsx` | legacy |  |  | 2 | `apps/candidate/test-legacy/policy-proposals.test.tsx` | SME policy proposal card on pre-V4 task page |
| `apps/candidate/test/profile-editor.test.tsx` | legacy |  |  | 10 | `apps/candidate/test-legacy/profile-editor.test.tsx` | ProfileEditor for template profiles (pre-V4) |
| `apps/candidate/test/rubric-editor.test.tsx` | legacy |  |  | 22 | `apps/candidate/test-legacy/rubric-editor.test.tsx` | S7 rubric editor / S4 policy picker (pre-V4) |
| `apps/candidate/test/rubric-weight-total.test.tsx` | legacy |  |  | 2 | `apps/candidate/test-legacy/rubric-weight-total.test.tsx` | S7 weight total and save bar (pre-V4) |
| `apps/candidate/test/rule-citation-picker.test.tsx` | legacy |  |  | 7 | `apps/candidate/test-legacy/rule-citation-picker.test.tsx` | S4 rule citation picker (pre-V4) |
| `apps/candidate/test/run-reviews.test.tsx` | legacy |  |  | 4 | `apps/candidate/test-legacy/run-reviews.test.tsx` | SME run reviews page (benchmark v3 run reviews) |
| `apps/candidate/test/save-help.test.tsx` | legacy |  |  | 4 | `apps/candidate/test-legacy/save-help.test.tsx` | Save bar and Ember help on pre-V4 task page |
| `apps/candidate/test/send-need.test.tsx` | legacy |  |  | 3 | `apps/candidate/test-legacy/send-need.test.tsx` | Send a need to PM (legacy needs) |
| `apps/candidate/test/step-tool-dropdown.test.tsx` | legacy |  |  | 4 | `apps/candidate/test-legacy/step-tool-dropdown.test.tsx` | S5 step tool dropdown (pre-V4) |
| `apps/candidate/test/studio-task-editor.test.tsx` | legacy |  |  | 4 | `apps/candidate/test-legacy/studio-task-editor.test.tsx` | Studio v3 task editor (studioV3 path) |
| `apps/candidate/test/studio.test.tsx` | legacy |  |  | 20 | `apps/candidate/test-legacy/studio.test.tsx` | Meta-compiler studio steps |
| `apps/candidate/test/workflow-graph.test.tsx` | legacy |  |  | 6 | `apps/candidate/test-legacy/workflow-graph.test.tsx` | Authoring v2.1 workflow graph |
