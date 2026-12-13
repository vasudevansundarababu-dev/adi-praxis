# M5-T11 · I5 source checks

Base `7e16b3ef13a399a8ed3ab7428b50ecf295ed0014` on `automation/v3-build`.

| Integration | Verified source |
|---|---|
| Project creation and authorization | `apps/api/src/routes/projects.ts:137,143,274,346` offers latest published versions and records the signed-in owner. `apps/api/src/routes/templates.ts:207,212` supplies the offerable catalogue. `apps/web/app/(console)/projects/new/page.tsx:10` and `apps/web/components/projects/wizard.tsx:216` supply the console entry and creation command. |
| Existing project and SME boundaries | `apps/api/src/policy/access.ts:9` limits reads and mutations to the tenant's Admin or owning PM. `apps/api/src/routes/work.ts:118,211` checks task ownership. `apps/api/src/platform/command.ts:35,182,229,259` guards commands with a body hash and transactional audit. |
| Stored definition and shared controls | `apps/api/src/benchmark-v3/v4-screen-store.ts:22,26,33` uses publication and the latest approved or default definition. `apps/api/src/benchmark-v3/v4-screens.ts:27,34,54` defines the kind tabs and validates C1 fit. `packages/screen-parts/src/renderer/c1-adapter.ts:116,156,207` validates wording and maps the setup fields. `packages/screen-parts/src/renderer/renderer.tsx:26,39,383` accepts wording, document and reference resources, and a submit label. |
| Setup pin and history | `apps/api/prisma/schema.prisma:639,4646,4675` identifies the project, original publication and stored definitions. `apps/api/prisma/migrations/20261220002100_studio_v4_release/migration.sql:1,23` and `apps/api/src/routes/studio-v4-releases.ts:27,30` establish the immutable release pin. `apps/api/src/anvil/jcs.ts:48` supplies canonical hashes. |
| Project wording schema | Studio pin `9e2e94a8ba8b61914b784a33d9cf5084b202531e`, `contracts/schemas/shared/project-wording.v1.schema.json` and `contracts/shared-SHA256SUMS`. The vendor copy is byte-identical and the API test checks its closed schema. |
| Legacy setup paths | `apps/api/src/routes/project-values.ts:24,27,38` requires a V3 release. `apps/api/src/routes/project-setup.ts:107,133,199,270,370` serves earlier setup work. `apps/api/src/routes/policy-library.ts:86` is the library publish command. |
| Authoring readers | `apps/api/src/benchmark-v3/project-export.ts:38,85` pins the published revision and SHA. `apps/api/src/projects/task-context.ts:116`, `apps/api/src/routes/content.ts:28,84`, and `apps/api/src/benchmark-v3/delegated-review-reference.ts:93,116` look up or validate the published content. |
| RL Gym read-only check | RL Gym C4 review pin `d7cee36b172ed04ffcea9bf9406536193acc5432`, `services/backend/src/anvil/rlgym/projects/export_v3.py:61,304` reads the library revision object. `runs/service.py:1612,1637,1676,1698` fetches the pinned policy library from the scorer registry and checks revision, bytes, and backing links. `results/scorer.py:254` identifies the judgment checks that grade against the frozen library. |
| Verification isolation | `apps/api/vitest.i3-scratch.config.mts:4` is the explicit scratch suite. `apps/api/test/studio-v4-release.scratch.ts:34` refuses a URL outside the disposable 55442 naming scheme. `.github/workflows/ci.yml:3,35` gates repo tests to manual dispatch, `.github/workflows/release.yml:4` limits release browser jobs to tags, and `.github/workflows/production-agent.yml:11` requires manual dispatch. |

## Principles check

P1–P3 project content stays on the project, with procedure version independent of
a declaration correction. P5 preserves independent template publication. P12–P13
reuse regular product authorization and actor records. P16–P18 use the same
persistence and standard controls for all declarations. P4, P6–P11, P15 and P19
preserve their existing product boundaries. P14 and P20–P24 record open
integration questions and keep verification isolated.
