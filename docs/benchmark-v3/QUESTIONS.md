# Authoring Benchmark v3 questions

The initial questions are recorded in M1-ASSUMPTIONS.md. The Coordinator maintains the shared questions and answers. Record Authoring-specific evidence here.


## Q-I4-C1-EMPTY-SETUP · A-392

**Decision needed.** Approve a C1 follow-up to permit exactly one ungrouped informational tab when the published template declares zero setup needs. Keep the existing one-populated-tab-per-kind rule when needs exist. A-392 decision 2 calls for the informational tab. C1's JSON Schema requires at least one tab and its semantic rule rejects every empty setup tab. The Authoring C5 adapter applies the same semantic rule. CODEX-RULES §3.2 requires I4 to stop when the shared contract needs a change.

**Evidence.** Studio `4a68023`, `contracts/schemas/shared/screen-definition.v1.schema.json:87` and `contracts/shared_rules.py:242–257`. Authoring `aa48cb23`, `packages/screen-parts/src/renderer/c1-adapter.ts:169–183`. The database-free probe called the pinned Studio rule and got `screen.setup_tabs_are_one_per_kind_of_need` at `/tabs/0`. Command and output are in Checkpoint 10 §4.

## Q-I4-C5-SETUP-COMPOSITION · A-392

**Decision needed.** Authorize a shared renderer change so the existing document library and project-queue picker can render inside grouped fields, preserving their existing widgets and appearance. Decision 5 keeps the shared parts as approved, and the implementation brief specifies extending the adapter mapping. At this pin the adapter can project the child kinds, but the shared renderer cannot draw those children. P17 requires the shared parts for both preview and product.

**Evidence.** In Authoring `aa48cb23`, run `rg -n 'document_library|pick_from_list|grouped_fields|drawControl|default: return null' packages/screen-parts/src/renderer/renderer.tsx`. The library and picker render at the top level at lines 395–403. Grouped fields call the scalar `drawControl` at 404–412. Its switch at 165–193 returns null for both child controls.

## Q-I4-CONFIRM-EMPTY-SETUP · A-392

**Decision needed.** Confirm whether the zero-needs **Confirm setup** action is delivered by I5, or explicitly bring that narrow state change into I4. Decision 2 says it works for an empty setup. The I4 brief, line 27, assigns Confirm setup to I5. The existing V2 section confirmation requires a declared section and a saved version, so it cannot confirm a zero-needs V4 project.

**Evidence.** In Authoring `aa48cb23`, run `rg -n 'confirm' apps/api/src/routes/project-setup.ts`. The two existing operations are profile-version confirmation at line 228 and section-version confirmation at line 297. The latter requires a section and saved content at lines 300–304.


### A-393 decisions

1. A publication with zero setup needs has no Project Setup definition. Screens and Project Setup both use the standard information message.
2. The standard document library and picker can render inside grouped fields. The shared parts suite exercises both.
3. I5 owns Confirm setup, including the zero-needs case.

## Q-I4-CORE-BASELINE · A-393

Does the coordinator want a separate task to move the six family keys out of the
core task-reservation contract? CODEX-RULES §3.5 requires the domain-word check.
The existing check emits six matches on one line of
`apps/api/src/benchmark-v3/task-reservation-contract.ts:6`. That source is
identical to the pinned I3 base, as verified by
`git diff --exit-code aa48cb23 -- apps/api/src/benchmark-v3/task-reservation-contract.ts`.
The new I4 core files emitted no matches. The draft remains open for review.

## Q-I5-SETUP-DECLARATION-CORRECTION · A-394

What authorized Studio operation delivers a corrected setup-need declaration to the
existing Authoring publication, and which published definition changes when it arrives?
S11 requires the same procedure version. The pinned release receiver rejects a
different digest for an existing release or template version, and the database
keeps the handoff and publication append-only. Checked with
`rg -n 'same|already|templateKey|version|digest' apps/api/src/routes/studio-v4-releases.ts`
and `apps/api/prisma/migrations/20261220002100_studio_v4_release/migration.sql`.
I5 tests the carry-over comparison for that correction. Intake of a correction
still needs the cross-product decision.

## Q-I5-CONFIRMED-LIBRARY-READER · A-394

Which confirmed snapshot and citation shape should the I8 exporter and the Gym
consume? Current Authoring V3 export pins a published library revision and SHA.
The Gym has a separate scorer-registry read and content checks for the pinned
revision. The I5 confirmation records numbered sections and the exact rule
references. This question is report-only in I5.

## Q-I5-BACKUP-QUEUES · A-394

A-392 says to pick the backup from the project's queues. C1 lets a template
declare a single queue need. Where does the PM add a backup queue in that case?
I5 exposes the approved picker over other queue names entered on the same project.
All eight F1 inputs have zero queue needs. This decision is needed before a
template with a single queue requirement can confirm setup.

## Q-I5-VERSION-MOVE-WITH-TASKS · A-394

Should previously assigned tasks stay pinned or go through a new review if the
project changes template version? The SME screen currently resolves the
project's active template in `apps/api/src/routes/work.ts`. I5 permits the
move before task history exists and preserves projects with previously assigned
tasks at their existing version.

## Q-I6-AUTHORING-PAGE-FRAME · A-395

Should I6 use the common widgets inside the existing Authoring console frame,
with the console-wide frame migration scheduled separately, or should I6 expand
to migrate the whole signed-in console to the approved `PageFrame`?

I6 calls for the standard page frame. Guidelines §8a and REQ-C02 require the
same frame across the product. At `d4d92740`,
`apps/web/app/(console)/layout.tsx:12,24–52` wraps every signed-in page and
renders the existing brand, menu, inbox and sign-out. The approved
`packages/screen-parts/src/frame/page-frame.tsx:38–52,66–112` renders those
areas itself, plus Skills. Putting the full component inside I6 would give
those pages two headers. Replacing the parent layout changes the screen
design across the console. Reusing the existing frame for this increment would
require an explicit scope decision.

Checked with `rg -n 'PageFrame|screen-parts' apps/web/app apps/web/components`,
`nl -ba 'apps/web/app/(console)/layout.tsx'`, and
`nl -ba packages/screen-parts/src/frame/page-frame.tsx`. The draft records the
question under A-395’s screen-design stop.

**Decision A-396.** The owner approved moving the frame throughout the signed-in
Authoring console as part of I6. See M5-I6-ASSUMPTIONS.md for the reused routes,
controls and readiness sources.

**Principles check.** P17 requires the approved shared widgets and guidelines
§8a governs their frame. P20 is supported by the pinned source. P21 keeps the
console-wide screen design decision with the owner.

## Q-G3h-JD-SOURCE-AUTHORITY · A-397

**Resolved in A-398.** The configured model receives the published procedure, project demographics, dates, task counts, wage and currency. Project Setup documents are excluded.

**Original question.** Which Project Setup material may the configured in-app model receive for a JD that feeds public recruitment? Proposed control: accept only a recruitment-safe excerpt explicitly selected by the owning PM or Admin, omit documents when no such excerpt exists, and require the person to review the proposed wording before Keep. Alternatively, specify the classes of saved documents or sections already approved for model processing and recruitment use.

**Source evidence.** The Project Setup document record holds section text and storage metadata with no recruitment clearance field (`apps/api/src/benchmark-v3/v4-project-setup.ts:17–31`). Its upload and save verify file safety and integrity (`apps/api/src/routes/v4-project-setup.ts:50–85`). The I7 client passes document text to the configured Vertex model (`apps/api/src/benchmark-v3/v4-task-authoring.ts:167–191`). The JD snapshot supplies the recruitment brief's summary (`apps/api/src/routes/opportunities.ts:35–69`; `docs/SPEC.md:160`). Keep controls the JD write, which occurs after the document would have been sent. P1 keeps bank material project-scoped, P21 requires authorization for the data-use control, and P22 authorizes the existing in-app model configuration.

**Verification.** Read the source at `4875516c` using `nl -ba` and `rg -n`. No prompt, database or product run was made.

## Q-G3h-MATCH-CRITERIA-AUTHORITY · A-397

**Resolved in A-398.** Automatic eligibility uses the existing approved candidate facts. Unmapped project criteria are shown as Not assessed for manual review, with no new candidate fact collected.

**Original question.** May project-defined criteria affect automatic eligibility only when bound to an existing allowed candidate fact, with other project criteria shown as unassessed for human review? If those other criteria must affect eligibility, specify the approved facts and how candidates can confirm them. The brief requires matching and project-defined questions, and leaves accepted applications empty.

**Source evidence.** `docs/SPEC.md:159,194–207` describes the allowed criteria and the effect of required filters. `docs/FLOW2-SME.md:149–157,350–356` limits what can be collected and used for eligibility and requires a requirements version and recheck when eligibility changes. The candidate schema has built-in fields and an Admin taxonomy attribute map (`apps/api/prisma/schema.prisma:741–765`). The current pool matcher checks fixed candidate fields and treats unknowns as unknown (`apps/api/src/forge/pool.ts:11–14,34–47,143–150`). A new project label does not identify an approved fact or establish a candidate's answer. P12 and P13 retain the existing people and assignment flow and human authority.

## Principles check

P1 and P2 keep project criteria and bank documents on the project. P12 and P13 preserve person-attributed actions and existing approval steps. P16 and P17 call for project-neutral rules and standard controls. P20 distinguishes source review from executed verification. P21 leaves the two security controls with the owner. P22 reuses the existing app model configuration. P24 keeps browser verification local.

## Q-D77-BUILD-PEERS · A-411

Which already-issued peer credential references should the C4 build use for
Authoring-to-Gym export delivery and Gym-to-Authoring receipt delivery and
export discovery? Please identify the approved build credential references and
workspace/client bindings without sending secret values.

The build launcher sets the peer URLs and workspace in
`comms/owner-steps/c4_build.py:96–170`. The startup path passes the explicit
environment to each process (`c4_build.py:186–252,720–745`).
`comms/owner-steps/c4-setup.py:400–433,481–514,756–794` adds browser OIDC and
the Studio release peer settings. These paths provide neither export peer
credential. Authoring's `apps/api/src/config.ts:126,295` defaults the Forge
client key to empty. Gym's
`services/backend/src/anvil/rlgym/common.py:129–148` verifies the matching
Forge key. Gym's `services/backend/src/anvil/rlgym/integrations.py:51–57,542–561`
uses its Authoring bearer for receipts and uses the shared Anvil setting as its
existing fallback. Authoring checks a scoped ANVIL caller
(`apps/api/src/auth/rbac.ts:34–65`,
`apps/api/src/routes/benchmark.ts:512–587`). The pilot uses separate bindings.
The Gym's existing publication check also reads Studio with the shared Anvil
bearer (`integrations.py:51–57,384–387`), so the build needs its approved
Gym-to-Studio binding to preserve that check.

Checked the launcher with
`rg -n 'RLGYM_|ANVIL_|build_environments|env=|saved_i3_peer_settings' c4_build.py c4-setup.py`
in `comms/owner-steps` and checked the two product routes and credential
lookups with `git show` and `git grep` on the respective
`origin/automation/v3-build` heads. The reviewed launcher leaves these
bindings unset. Any separate runtime provisioning is unverified.

D-77 Part 2 step 1 is held at the credential check. The push paths, safety net,
Arriving strip, receipt display, tests and screenshot remain pending.

**Principles check.** P12–P14 preserve the owner's Export and the service
handoff boundary. P20 records what was verified from source. P21–P22 keep
credential selection with the owner. P24 keeps browser checks local.

**A-412 decision.** Build and verify with fixtures. The owner runs the
build-only peer provisioning step. Build credential setup and rollout remain
with the owner and coordinator.

## Q-D80-TUTORIAL-ADMISSION · A-413

D-80 asks an Admin to generate a live tutorial in C4 at $5 per video and
$20 per UTC day, while preserving the existing worst-case reservation.
With the current defaults, the reservation is $2.61 per chapter: two
8-second clips, up to two attempts each at $0.08/sec, plus $0.05 for
script and narration. An overview plus one form section already reserves
$5.22. The legacy profile reserves $23.49 for nine chapters, which also
exceeds the daily cap. The form schemas require at least one section.

The Admin's existing **Generate tutorial** button posts to the Admin-only
route and is disabled when the same cost check refuses the run.
`apps/web/components/templates/tutorial-video-panel.tsx:48–53,107–114`,
`apps/api/src/routes/tutorial-videos.ts:41–54`,
`apps/api/src/forge/tutorial-video/plan.ts:36–56`,
`apps/api/src/forge/tutorial-video/cost.ts:6–19,46–50`,
`apps/api/src/forge/tutorial-video/stitch.ts:11–12`,
`apps/api/src/config.ts:232–234`,
`packages/shared/src/template-profile/schema.ts:312`, and
`packages/shared/src/template-profile/v2.ts:208`.

Which template should fit the first run, and which change does the owner
approve for it: a budget that covers the full worst case, or a tutorial
plan with a lower worst case within the $5/$20 limits? The offline
reproduction used `loadConfig`, `estimateUsd` and `capProblem` under
`NODE_ENV=test` with fixture settings.

The C4 launcher lists the Authoring API and both web apps, but no Authoring
worker (`comms/owner-steps/c4_build.py:186–260`). The tutorial handler runs
in `apps/api/src/worker.ts:47–48,60,114`. Please confirm whether C4 already
runs the worker separately or approve wiring it into the build. Also confirm
the emulator preview path: the existing adapter calls IAM-backed URL signing
(`apps/api/src/candidate/storage.ts:36–39`), so emulator bucket selection
alone leaves preview unverified.

**Principles check.** P2–P3 keep template data and procedure out of this
decision. P13 preserves the Admin's manual start. P20–P22 document the
verified refusal and leave spend and runtime decisions with the owner.
P24 keeps GitHub browser checks untriggered.

**A-414 decision.** The owner raised the limits to $25 per video and $50
per UTC day. The existing worst-case reserve stays in place. The owner
will choose a template and use **Generate tutorial**. C4 uses the local
storage emulator and starts the Authoring worker with the API settings.
