# M1 assumptions — authoring

Reviewed against `origin/main` at `7b05f2f34f8a27de084a6bb0136462fabba703f3`, also verified as the remote `forge-v3-authoring` base. Local topic `codex/m1-foundation-authoring` is isolated. This is a pre-implementation inventory. M1-T1 waits for the exact comms approval.

| Task and proposed scope | Existing source evidence at the branch base |
|---|---|
| M1-T1 route snapshot | `apps/api/src/app.ts:276` buildApp and `:392,513` local /api/v1/openapi.json route. Use an isolated fixture Fastify app and list all registered routes without calling any external product. |
| M1-T1 tables and tests | `apps/api/prisma/schema.prisma:449,601,935,1046,2879` model evidence. Existing commands `apps/api/package.json:12,57`, `apps/web/package.json:10,26`, `apps/candidate/package.json:10,26`, `packages/shared/package.json:28,36`. Enumerate actual vitest projects and IDs. |
| M1-T3 table and enum changes | `apps/api/prisma/schema.prisma:55,135,449,601` TemplateStatus, ProjectStatus, Template, Project. Tasks `:935,2879`, approved receipts `:1046` read-only. Shared status contracts `packages/shared/src/templates.ts:4–5`, `packages/shared/src/projects.ts:5–19`. New migration follows existing `apps/api/prisma/migrations/20261220000000_benchmark_coverage_tenancy/migration.sql:1`. No archive epoch or v3 linkage discriminator assumed. |
| M1-T3 task mutations | `apps/api/src/routes/work.ts:103,277,349` ownTask guard, PUT task and POST submit. `apps/api/src/routes/forge-review.ts:50,56,62,162` decisions, send-back, correction and candidate reviewer decision. `apps/api/src/routes/task-review.ts:132,138,144` ordinary decision, stage decision and expert edit. Read guard compatibility `work.ts:175`. Do not read or modify protected key endpoints. |
| M1-T3 export mutations and reads | `apps/api/src/routes/benchmark.ts:453` RL Gym export, `apps/api/src/routes/project-export.ts:169` generic export, `apps/api/src/routes/legacy-project-export.ts:123` separate legacy export. Stored export read/download `project-export.ts:140,213`. Existing shared project loader `apps/api/src/routes/projects.ts:95`. |
| M1-T3 archive lists | `apps/web/app/(console)/projects/page.tsx:11` ProjectsPage, `apps/web/app/(console)/templates/page.tsx:1` templates route, `apps/api/src/routes/projects.ts:186` project list and `apps/api/src/routes/templates.ts:111` role-gated templates. Status DTO and badge adjustments limited to display and filter. Clarify implicit v3 creation and allowed archive-only actions in Q-3. |
| M1-T6, T7 | Add `contracts/studio-v3/` schemas, fixtures, SHA manifest. Add API fixture and deny-list tests with REQ IDs. Existing Ajv pinned at `apps/api/package.json:53`; no new validator package presumed. |
| M1-T8 Authoring manifest evidence | `apps/api/src/routes/anvil-templates.ts:226,250,268,286,333` integration contract, validate, propose, status and qualifications. Studio owns T8 comparison test; Authoring supplies actual route manifest. |

## Proposed new paths
- M1-T0: `docs/benchmark-v3/M1-ASSUMPTIONS.md`, `docs/benchmark-v3/M1-REPORT.md`; new against the verified base.
- M1-T1: `docs/benchmark-v3/SNAPSHOT-BASE/{routes.json,tables.txt,tests.txt,make_snapshot.*}`; created only after approval.
- M1-T2: `docs/benchmark-v3/{TRACE.md,QUESTIONS.md,REMOVED.md,CORE-PATHS.txt}`.
- M1-T3: new archive migration and REQ-B2 tests adjacent to confirmed application paths. Exact guard location and additional mutation scope depend on Q-3. New names and tests will be recorded with exact paths before implementation.
- M1-T6/T7: repo-local REQ-I2 and REQ-G3 tests, or their Studio counterparts as applicable. Domain terms remain fixture content only. New core directory entries are scoped to this milestone; neither historic code nor tests are retroactively scanned.
- Files named as **new** have no base line number. No inferred route, column, function, or use-case truth will be used as if it already exists.

## Questions and safe defaults
- Q-1 (M1-T0/G1): All fetched bases already track `.env.example` by filename. The literal gate regex matches it, while the repo instructions permit a configuration example. No file contents examined. Preserve the existing sample pending a decision on the exact gate; do not mark it passed.
- Q-2 (M1-T8): Studio coordinator actually invokes the absent Gym `selection-rules/resolve` route. The brief stops that subtask when used. Preserve it and do not add routes, delete callers, or rely on the stub as authority.
- Q-3 (M1-T3): Confirm archive guard breadth, Studio release resume/other writes, and how each platform recognizes v3 creation if there is no explicit version marker in its existing request. Preserve archived reads; do not invent markers or routes.
- Q-4 (M1-T5): Need exact authorized AML SOP packet and KYC K1 design/evaluator file paths. The previously cited local Downloads/Task path is absent. Do not substitute synthetic outcomes for SME truth.
- Q-5 (M1-T5/G1): Confirm K2 SOP and expected evidence, and accept explicit K3/K4 `BLOCKED.md` per T5 while those SOPs are unavailable. Distinguish README’s 8-use-case gate from six possible valid fixtures.
- Q-6 (M1-T1): Gym baseline builds a module-level FastAPI app. Confirm using its registered routes without starting the app is the intended snapshot target. No factory is assumed.
- Q-7 (M1-T0): Verify the untouched installed skill snapshot enters the Studio milestone draft PR targeting `forge-v3-studio`. The base branch currently remains the exact cut from main. No baseline skill behavior will be rewritten.
