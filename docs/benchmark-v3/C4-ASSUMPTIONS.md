# C4 Authoring source references

Baseline a960080b. A-350 supersedes the console password and temporary-password rules in
docs/DECISIONS.md:7–8,400–415,419–421 and docs/testing/DECISION-REGISTER.md:11,137–145.
A-354 and A-355 retain the SME app's Offline and Online sign-in paths.

- apps/api/src/routes/auth.ts:21–87 and apps/api/src/routes/users.ts:46–72,148–164 implement console login, logout, profile and password management.
- apps/api/src/auth/sessions.ts:5–75 and apps/api/prisma/schema.prisma:367–411 distinguish the existing staff and SME server-side session audiences.
- apps/api/src/auth/rbac.ts:105–158 resolves the audiences and applies the route's declared access policy.
- apps/api/src/routes/forge-sourcing.ts:22,155–169 allows Admin and PM assignment. apps/api/src/forge/sourcing.ts:43–48 scopes the project to the tenant and, for a PM, to ownership. apps/api/src/routes/forge-review.ts:22,52–56 applies the same roles to the Tasks tab decision.
- apps/api/src/platform/command.ts:60–84,190–210 and apps/api/src/platform/audit.ts:19–35 write the authorized command and its audit in one transaction. apps/api/src/routes/work.ts:466 onward submits the task under the separate candidate session.
- apps/candidate/lib/forge.ts:131–134 and apps/candidate/components/sign-in-form.tsx:132–149 select the existing Offline form. The Online credentials route remains at apps/api/src/routes/candidate-password.ts:44–111.
- apps/web/lib/api.ts:8–21 supplies the console user and packages/shared/src/api-proxy.ts:61–72 forwards the new redirects and cookies.
- The signed logout callback is created under A-358. [Back-Channel Logout](https://openid.net/specs/openid-connect-backchannel-1_0-final.html#Validation) and [Keycloak endpoints](https://www.keycloak.org/securing-apps/oidc-layers) define the provider protocol.
