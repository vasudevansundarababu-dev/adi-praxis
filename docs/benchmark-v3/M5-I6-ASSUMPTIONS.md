# I6 source and scope

A-396 approved the shared frame for all signed-in console pages. Checkpoint 12 and REQ-E13 retain the existing Admin and owning PM permissions and the project lifecycle. The implementation is on `automation/i6-people-assignment` from `b52cf6b1`.

| Behavior | Source |
| --- | --- |
| Signed-in layout, current user, navigation, logout and theme | `apps/web/app/(console)/layout.tsx:10`, `apps/web/lib/api.ts:18`, `apps/web/lib/nav.ts:93`, `apps/web/components/shell-controls.tsx:5,23` |
| Workspace name, inbox rows and brand mark | `apps/api/src/routes/auth.ts:80`, `apps/api/prisma/schema.prisma:354,381`, `apps/api/src/routes/benchmark.ts:1063`, `apps/api/src/anvil/run-review-access.ts:94`, `apps/web/components/brand.tsx:19` |
| Shared frame, Skills and the local execution gate | `packages/screen-parts/src/frame/page-frame.tsx:38,77`, `packages/screen-parts/src/skills/skills-screen.tsx:23`, `packages/screen-parts/src/skills/where.ts:8,24`, `packages/screen-parts/assets/skills-character.webp`, `infra/terraform/modules/run-services/main.tf:175` |
| Project people, available people, required workers and assignment entry points | `apps/api/src/routes/forge-sourcing.ts:87,128,139,148,159,183`, `apps/api/src/forge/sourcing.ts:44,94,120,173,257,329,424,439` |
| Request shape, browser mutation and server audit identity | `packages/shared/src/forge.ts:36,72,383`, `apps/web/lib/client-api.ts:16`, `apps/api/src/platform/command.ts:35,204`, `apps/api/src/auth/sessions.ts:10,41,57` |
| Exact project version, confirmed setup and effective published screen | `apps/api/prisma/schema.prisma:639,647`, `apps/api/src/benchmark-v3/v4-project-setup.ts:96,153`, `apps/api/src/benchmark-v3/v4-screen-store.ts:22,33`, `apps/api/src/routes/v4-project-setup.ts:23,68` |
| Shared I6 widgets | `packages/screen-parts/src/widgets/table.tsx:41`, `packages/screen-parts/src/widgets/table-with-row-form.tsx:34`, `packages/screen-parts/src/widgets/showing.tsx:44`, `packages/screen-parts/src/widgets/form.tsx:28`, `packages/screen-parts/src/widgets/message.tsx:35`, `packages/screen-parts/src/widgets/pick-from-list.tsx:23`, `packages/screen-parts/src/widgets/status-pill.tsx:23`, `packages/screen-parts/src/controls/text.tsx:15,99`, `packages/screen-parts/src/controls/choices.tsx:25` |

The shared menu displays each destination already available for the person's roles and flow. Existing page content supplies its heading. The frame converts existing inbox items to notifications and keeps their titles, details and links in source order. Skills uses the shared screen and opens without starting any skill locally. Hosted skill execution and the `assign-tasks` skill are outside I6.

The V4 people and assignment views use the existing project records, forms and request schemas. The readiness check is advisory on reads. Assignment and author replacement each recheck it inside the command transaction with the I5 project lock. Existing projects without a Studio V4 publication retain their earlier assignment behavior. No route or screen was removed. No I7 candidate app, work route or renderer file is shared with this change.

**Principles check.** P1 and P18 keep assigned people and setup on the project. P12 and P13 preserve the approved roles, commands and signed-in attribution. P16 applies the same rules to each V4 publication. P17 uses the approved shared frame and widgets. P20 and P21 tie the change to checked sources and A-396. P22 and P24 keep live products and hosted browser jobs out of verification.
