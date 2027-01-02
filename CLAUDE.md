# ADI Praxis — instructions for Claude Code

ADI Praxis (by ADI-Labs) is a platform where experts author diverse, verified tasks
from domain workflow templates (e.g. Banking / KYC), feeding an append-only dataset
used by a separate RL Gym platform.

## Read first
- `docs/SPEC.md` — main spec: personas, flows 1–4, diversity and coverage, Approved
  Task Dataset, data model, API, stack, branding, GCP deployment, build plan (M0–M8).
- `docs/FLOW2-SME.md` — SME candidate flow (sign-in, identity, profile, selection,
  onboarding). Wins over SPEC.md on anything candidate-facing.
- `docs/TASK-KYC.md` — what a KYC authoring task contains, author workbench, review.
- `docs/SME-SUPPLY.md` — M10: SME supply (partners), certification, tiers and payments. Awaiting sign-off.
- `docs/RELEASES.md` — branches (`main`, `release/1.0`) and the rule that tester defects are fixed in both.
- `docs/brand/` — logo. Colours and rules are in the Branding section of SPEC.md.

## How to work
1. Build ONE milestone at a time, in order (M0, M1, ...). Do not start the next one
   until I say so.
2. Before writing code for a milestone, list your assumptions and open questions,
   and wait for my answer.
3. Write tests for every acceptance criterion in the milestone. All tests must pass
   before you say the milestone is done.
4. Anything the spec marks as a separate spec or external system (RL Gym, LinkedIn
   Apply Connect, other workflows' task definitions) gets a clearly named interface
   and a stub or mock. Do not invent its behaviour.
5. Use mocks for Stripe, Google sign-in, Vertex AI and email/SMS in local dev and
   tests. Never call live services from tests.
6. Commit in small, logical steps with clear messages. Never commit secrets; use
   `.env.example` for configuration names.
7. Keep `docs/` as the source of truth. If the code must differ from the spec, stop
   and ask rather than silently changing behaviour.

## Non-negotiables
- `ApprovedTaskRecord` and `RLReviewRecord` are append-only, enforced in the database.
- AI output never makes a final selection, rejection or task-acceptance decision;
  a human Reviewer does.
- Identity images and ID numbers are never stored in this platform.
- Task content is synthetic only; no real customer or employer data.
- Every state change is authorised, idempotent and written to the audit log.

## Stack (see SPEC.md for detail)
TypeScript monorepo (pnpm workspaces): `apps/web`, `apps/candidate`, `apps/api`,
`packages/shared`. Next.js + Tailwind, Node API with Zod + OpenAPI, PostgreSQL +
Prisma + pgvector, Redis + BullMQ, Vitest + Playwright, docker-compose for local dev,
Terraform + GitHub Actions for GCP (M8).

## Product principles (approved by the owner, 12 Dec 2026)

Read `docs/PRINCIPLES.md` before any design or code change. It holds 24 principles, each with a
one-line test, and it is the same in the Studio, Authoring and RL Gym repositories.

- Check every design, change request, skill and code change against every principle before it is
  shown to the owner or opened as a pull request.
- End each design or pull request description with a short "Principles check": each principle it
  touches, and how it complies.
- If a change conflicts with a principle, stop and say which one. Do not propose or build around
  it, and do not decide it yourself. Only the owner changes the list.

The ones most often at stake in code:
- The template carries no data, and nothing in its compiled form changes when cases are added.
- Studio does not plan and does not solve cases; the model makes its own plan for every case.
- Bank content (SOPs, rules, policies, queues, time zone) belongs to the project, not the template.
- Tools live in the environment; a new tool is a new environment version, never a template change.
- The suite ties project, task, environment, dataset and scoring profile; the RL Gym does not check
  dataset hashes in the template, and nothing about scoring is chosen in the template.
- Nothing is written for one template, project, task or person: no use-case names or constants.
- Automation acts as the person, on the same screens; no service or automation account does a
  person's step.
- Code check-in: until GCP deployment is enabled, no browser checks run on GitHub. Before a push or
  pull request, read the workflows on the target branch; if a browser job would start, mark the
  commit to skip checks or stop and ask.

## Tests (owner, 1 Jan 2027)

- Only K1 and the templates being authored now (K2) are current. Tests for older templates and environments are
  retired to `apps/api/test-legacy/` and `apps/candidate/test-legacy/`: kept, but not run, not counted and not
  repaired. Do not add tests there or fix one there unless the owner asks.
- Each task: run the core suite (`scripts/core-regression.sh --docker`, or with `TEST_DATABASE_URL` and `REDIS_URL`
  set) plus the test files for the area you changed, and report both.
- Before a merge batch: the current full suite (`npx vitest run` in `apps/api` on a throwaway Postgres and Redis, and
  in `apps/candidate`), never the `vitest.legacy.config.ts` runs.
- A new test for the current flow goes in `apps/api/test/` or `apps/candidate/test/`. Add it to that folder's
  `CORE-REGRESSION.txt` when it covers a flow area the list does not yet cover.
- `TEST-AUDIT.md` lists every test file's class and the known failures on head.
