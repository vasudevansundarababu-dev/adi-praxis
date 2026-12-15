# M2 Rule Studio peer operations

Settled by builder, per design in A-419 and A-422.

| Use | Verified source |
|---|---|
| Receive the two Gym service operations on the C4 export peer's existing client and workspace binding | `apps/api/src/auth/rbac.ts:80`, `apps/api/src/app.ts:416` |
| An immutable Authoring V4 export carries the confirmed Setup. The export stores canonical document SHA-256 | `apps/api/src/routes/v4-export.ts:71`, `:86`; `apps/api/prisma/schema.prisma:3530` |
| Draft using the Gemini route already used by Authoring, including its Vertex project, region, model and Google ADC | `apps/api/src/meta-compiler/drafter.ts:115`, `apps/api/src/policy/rule-assistant.ts:311`; C4 launch settings `comms/owner-steps/c4_build.py:274` |
| Mutations use the existing body-hash idempotency and audit transaction. A replay can return a draft without a second model call | `apps/api/src/platform/command.ts:115`, `:173`, `:258` |
| The Setup fix is visible to the existing project's owner PM and Admin. A request changes no Setup revision | `apps/api/src/policy/access.ts:5`, `apps/api/src/routes/project-setup.ts:99`, `apps/web/components/projects/setup/v4-project-setup.tsx:135` |

The draft operation calls the configured Authoring Gemini adapter behind the existing C4 peer. The Gym initiates the request from the person's Rule Studio action. This keeps Vertex project selection and ADC in their established runtime. The build acceptance uses the coordinator's rollout and the existing owner sign-in.

## Principles check

P1–P11 leave bank content and procedure with their existing owners. P12–P18 preserve human confirmation and review and show the fix request using the shared Setup message. P19 keeps scoring in the Gym. P20–P24 use synthetic data and the established peer and ADC route, and keep browser checks local.
