# I4 Screens source checks

The approved build uses Authoring `aa48cb23`, Studio's pinned shared contract
`9e2e94a8ba8b61914b784a33d9cf5084b202531e`, and decisions A-392–A-393.
The line references below are at the respective source pins.

| Contract or integration | Source verified |
|---|---|
| Closed C1 shape, exact reference, field placement and approval | Studio `contracts/schemas/shared/screen-definition.v1.schema.json:5,17,56,87,90,135,250` and `contracts/shared_rules.py:214–257` |
| Field parts, setup needs, value kind and choices | Studio `contracts/schemas/shared/template.v4.schema.json:114,186,468` |
| Frozen intake and immutable receipt | `apps/api/src/routes/studio-v4-releases.ts:20,37,45,52`, `apps/api/prisma/schema.prisma:4644,4661`, `apps/api/src/benchmark-v3/v4-release-contract.ts:72,114,159` |
| Template lineage lock, Admin Publish and publication display | `apps/api/src/routes/templates.ts:121,396`, `apps/web/app/(console)/templates/[id]/page.tsx:144` |
| Required idempotency key, hash and command replay | `apps/api/src/platform/command.ts:29,180,258` |
| Person identity and project authorization | `apps/api/src/auth/actor.ts:5,59`, `apps/api/prisma/schema.prisma:367,639`, `apps/api/src/policy/access.ts:5,9` |
| Project setup, Project page, and existing project DTO | `apps/api/src/routes/project-setup.ts:88`, `apps/web/app/(console)/projects/[id]/page.tsx:19`, `apps/web/components/forge/project-page.tsx:25,59`, `apps/api/src/routes/projects.ts:45,57,75`, `packages/shared/src/projects.ts:342` |
| SME assignment, draft, save and submit boundaries | `apps/api/src/routes/work.ts:87,114,208,348,466`, `apps/api/prisma/schema.prisma:1029,1064`, `apps/candidate/app/tasks/[id]/page.tsx:21,31`, `packages/shared/src/tasks.ts:206` |
| Console and candidate authenticated browser calls | `apps/web/lib/client-api.ts:15`, `apps/candidate/lib/client.ts:4` |
| C1 adapter, fit, standard control selection, tab grouping and keyed rendering | `packages/screen-parts/src/renderer/c1-adapter.ts:63,147,157,168,187`, `packages/screen-parts/src/renderer/check.ts:28`, `packages/screen-parts/src/controls/control-for.ts:30`, `packages/screen-parts/src/renderer/renderer.tsx:22,389,423` |
| Shared document library, reference picker, actions and help | `packages/screen-parts/src/widgets/document-library.tsx:13,50,65`, `packages/screen-parts/src/widgets/pick-from-list.tsx:6,23`, `packages/screen-parts/src/widgets/form.tsx:51,75`, `packages/screen-parts/src/widgets/floating-help.tsx:8,31,102` |
| Contract manifest and scratch database pattern | `contracts/studio-shared/SOURCE.json:1`, `apps/api/vitest.i3-scratch.config.mts:3`, `apps/api/test/studio-v4-release.scratch.ts:31` |
| Workflow and packaging boundaries | `.github/workflows/ci.yml:1–30`, `apps/api/Dockerfile:9–23`, `apps/web/Dockerfile:6–24`, `apps/candidate/Dockerfile:6–24`, `apps/web/app/globals.css:1`, `apps/candidate/app/globals.css:1` |

The signed-in walkthrough needs the published F1 versions. The available F1
input files declare version 1. The F1 checkpoint records that Studio stored
their successor drafts as version 2. Local carry-over verification used copies
in memory with that identity and never modified the design files.

## Principles check

P1–P5 keep values outside screen definitions and keep approval independent of
template Publish. P6–P11 and P19 leave environment, cases and scoring in their
existing flows. P12–P18 keep approvals with the signed-in Admin, scope entries
to their owner and use the approved shared controls for all templates. P20–P24
record verification limits, use scratch or database-free tests, and keep
browser checks local.
