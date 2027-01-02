# ADI Praxis — decision log

Decisions taken while building, where the specs were silent, ambiguous or in conflict. Entries marked
**(chosen by Claude)** were made without a question to the product owner, at their request to finish the remaining
milestones without interruption (26 Sep 2026); each was the option Claude would have recommended. Please review them.

## M0 Foundation (all confirmed by the owner)
- Internal sign-in: email + password (argon2id), server-side sessions.
- Logo: ADI Praxis mark + wordmark with the tagline set as text; mark cropped for icons.
- Append-only enforcement and the UI smoke test deferred to M6; staging pipeline deferred to M8.
- Stripe Identity webhook path: `/integrations/stripe/identity-webhook` (FLOW2 wins).

## M1 Templates (confirmed)
- FLOW 1 offers only the newest published version of each workflow.
- Publishing needs the core fields (name, primary work, verification, human gate, TPT, skills, task mode).
- KYC template seeded with SPEC's example coverage dimensions and edge cases, as a draft.
- Added `PATCH /templates/{id}` (drafts) and `POST /templates/{id}/versions`.

## M2 FLOW 1 (confirmed)
- Demographic taxonomy seeded with standard lists (ISO 3166, ISO 639-1 + CEFR, ISCED, IANA).
- Start and end dates required to submit; working days are Monday to Friday.
- Cancelling is allowed from READY_FOR_STAFFING.

## M3 FLOW 2 core (confirmed)
- Synthetic candidates for local dev; SelectionGate stub until M4.
- No age-band filter (FLOW2 §9 forbids matching on age).
- City radius matched through a Geocoder interface (offline table in v1).
- Scoring definitions (skills 50, experience 20, language 15, availability 15, preferred bonus 10) as documented.
- Missing JD: keep, reuse an identical JD, or rebuild from the frozen snapshot.

## M4a sourcing and candidate access (confirmed)
- M4 split into three slices.
- Google sign-in and Stripe Identity: real adapters ready, mocks locally; production refuses mocks.
- Opportunity: text + PDF/DOCX import with human-confirmed text.
- 18+: attestation at first sign-in + over-18 derived from Stripe's result (date of birth never stored).

## M4b SME profile (confirmed)
- Claude via Vertex AI (`claude-opus-5`, one retry on `claude-opus-4-8` after a refusal).
- Default question policy, editable by the owner.
- Evidence: PDF/DOCX/PNG/JPG up to 10 MB, private storage, malware-scanner stub.
- Sensitive chat content: only a redacted copy is kept.

## M4c selection, onboarding and assignment (confirmed)
- Country of work, languages, time zone and hours are collected in onboarding and feed the matching record.
- A project is STAFFED when enough candidates have **accepted**; declined or expired (7-day) proposals free the slot.
- Contributor terms are Admin-managed and versioned; placeholders are seeded for local dev and block onboarding in production.
- Reviewers are assigned per project.
- **(chosen by Claude)** The suitability assessment runs in the worker on `enrollment.submitted` (Claude on Vertex, or local rules). If the model is unavailable or its output fails validation, the reviewer can retry or review without a recommendation; nothing is decided automatically.
- **(chosen by Claude)** Reviewer endpoints are `/review/enrollments/...` rather than SPEC's placeholder `/applications?status=IN_VALIDATION`, because FLOW2 calls the application an enrollment. SPEC's API table is updated.
- **(chosen by Claude)** A PM "Assign" now sends a proposal (FLOW2 C08). Only acceptance counts towards STAFFED and emits `candidate.assigned`. The stub gate that assigns directly is kept only as a named test double.
- **(chosen by Claude)** At acceptance the server rechecks: account, identity, selection, scope expiry, contribution role, onboarding and current terms, unresolved conflicts, the pinned requirements version, and the concurrent-project limit (accepted work on other projects), under a row lock on the candidate.
- **(chosen by Claude)** Being selected for a pool counts as covering that pool's template skills in the matching record, so the expert can match the project that selected them. Lists from earlier pools are merged, not replaced.
- **(chosen by Claude)** Candidate-declared conflicts block proposals until a Reviewer assigned to that project (or an Admin) resolves them. A reviewer who declares a conflict can no longer see or decide that application.
- **(chosen by Claude)** "Open workbench" issues a single-use handoff token that is valid for 10 minutes and stored only as a hash. Until FLOW 3 (M5), the workbench page confirms the handoff and says tasks will appear when the project starts.
- **(chosen by Claude)** Declining a proposal records an optional reason and has no effect on pool status or matching.

## M5 FLOW 3 tasks, KYC workbench and review (chosen by Claude)
- **(chosen by Claude)** Built in three slices (M5a tasks and invites, M5b KYC definition, M5c review and dataset).
- **(chosen by Claude)** Tasks are issued when an expert accepts (C08): up to the open-task cap (3), then pulled one at a time up to the per-expert cap. Tasks may start while the project is still STAFFING; the project moves to IN_PROGRESS once STAFFED with work issued.
- **(chosen by Claude)** Coverage slots: required cells and edge cases first, then the open-slot share, then optional cells and edge cases, then combinations of dimension values. Edge-case slots let the author choose the other tags. A slot whose jurisdiction is outside the expert's approved scope is not offered.
- **(chosen by Claude)** The per-expert cap counts held and accepted tasks; rejected and reclaimed tasks free a place. Reclaiming clears the draft and releases the slot.
- **(chosen by Claude)** Invites go by email (SMTP; Mailpit locally). SMS has an interface but no sender, because FLOW 2 collects no phone numbers and no provider is chosen. Resending revokes the old link, since only token hashes are stored. Production requires SMTP_HOST.
- **(chosen by Claude)** Near-duplicates use Vertex AI `text-embedding-005` (768 dimensions; a hashing mock locally) with pgvector cosine search across the workflow's template lineage, plus a structured comparison of coverage tags and key inputs. Flags never block submission. If the embedding service is down, submission waits (503) so no task skips the check. There is no ANN index in v1; exact search is fine at this scale.
- **(chosen by Claude)** KYC task structure and checks follow TASK-KYC. Human-gate compliance means approve/reject recommendations and high-risk ratings must escalate or describe a hand-off to a person. Tool steps must reference a defined response (replayable). The edge-case match is a keyword heuristic, and the Reviewer confirms coverage.
- **(chosen by Claude)** The synthetic-data scan flags checksum-valid IBANs and cards, national ID formats, labelled passport and company numbers containing digits, and emails and phones outside reserved or fictitious ranges. Flags block submission until explained. Detecting text copied from known sources needs an external corpus and is not done in v1.
- **(chosen by Claude)** Added task status REJECTED (TASK-KYC R03). Confirmed real data is quarantined: the output, submission copies and embedding are removed.
- **(chosen by Claude)** Task review uses the same per-project Reviewer assignment as selection. Self-review is detected by matching the reviewer's email to the author's contact email; declared conflicts also block.
- **(chosen by Claude)** ApprovedTaskRecord is written in the accept transaction with a SHA-256 content hash chained to the previous record, in `seq` order under an advisory lock. The database-level append-only rules and the nightly verification come in M6.
- **(chosen by Claude)** Machine clients (client API, RL Gym) use Admin-issued Bearer keys, stored as hashes, shown once and never kept in idempotency replays; they audit as SERVICE.
- **(chosen by Claude)** Blind solve (TASK-KYC optional) is not built in v1; it stays an open question.

## M6 Approved Task Dataset (chosen by Claude)
- **(chosen by Claude)** Append-only is enforced by triggers (reject UPDATE and DELETE; TRUNCATE only with the session setting `praxis.allow_truncate`, used by test resets) and by revoking UPDATE/DELETE. It covers ApprovedTaskRecord, RLReviewRecord, AuditEvent, SelectionDecision and TaskReview. The app must run as a non-superuser in staging and production (M8), because superusers bypass grants.
- **(chosen by Claude)** RLReviewRecord's `delivered_at` moved out: delivery to RL Gym is tracked in a separate table (M7) so the record itself never changes.
- **(chosen by Claude)** One hash chain per table across clients, ordered by `seq` (assigned under a transaction-scoped advisory lock). The content hash covers the record's input, output and lineage fields plus prev_hash, using stable JSON.
- **(chosen by Claude)** The nightly verification is a BullMQ job scheduler in the worker (03:00 UTC). Each run writes an audit event per client; a break also logs an ERROR with `alert: true`, which M8's log-based alert pages on.
- **(chosen by Claude)** The dataset API is read-only for Admins and RL Gym (API key); PMs use the dashboard instead. Corrections are Admin-only and append a superseding record with the same lineage.
- **(chosen by Claude)** The UI smoke test uses Playwright with system Chrome locally, on isolated ports and a `praxis_e2e` database.

## M7 FLOW 4 RL Gym result review (chosen by Claude)
- **(chosen by Claude)** RL Gym authenticates with an Admin-issued RL_GYM API key. A duplicate `(rl_run_id, rl_task_id)` returns the existing request (200) and creates nothing. Source records must exist in the dataset.
- **(chosen by Claude)** An RL_REVIEW task belongs to the project of its first source record, so "qualified reviewers" are those assigned to that project (or Admins). RL tasks are excluded from expert queues, PM task lists, dashboards and completion. A reviewer claims a review before judging it; a finished review ends in SUBMITTED.
- **(chosen by Claude)** Every eval metric gets exactly one agree/disagree; a comment is required on every FAIL and every disagreement. Comments may be pinned to a trajectory step and tagged with an active failure reason code. Large trajectories arrive as a signed URL that the reviewer opens; the server never fetches it.
- **(chosen by Claude)** RLReviewRecord uses the same hash chain and append-only rules as the dataset, and the nightly job verifies both chains. Delivery state lives in RLResultDelivery.
- **(chosen by Claude)** Results go by a Stripe-style HMAC-signed webhook (`RL_GYM_WEBHOOK_URL`, secret of 32+ characters) with 8 exponential retries. Without a URL, results stay `PULL_ONLY` for `GET /integrations/rl-gym/results`. RL Gym's receiving side is outside this spec; tests use a mock that verifies signatures.

## M8 GCP deployment (chosen by Claude)
- **(chosen by Claude)** Code only: Terraform and GitHub Actions were written and checked (`terraform validate`, actionlint, local image builds), but nothing was applied, pushed or deployed.
- **(chosen by Claude)** Region `us-central1` (SPEC default). The domain, the email/SMS providers and the monthly budgets are still open, so they are variables.
- **(chosen by Claude)** Added `APP_ENV` (staging|production). Staging runs production builds (no mocks) but accepts Stripe test-mode identity; only production requires live identity.
- **(chosen by Claude)** One API image serves the API, worker and Cloud Run jobs (`migrate`, `verify-chains`, `seed`). The Next apps build as standalone images with no environment-specific values baked in: settings formerly read from `NEXT_PUBLIC_*` are now read at runtime.
- **(chosen by Claude)** The nightly chain verification runs as a Cloud Run job from Cloud Scheduler, as SPEC says; the worker's own schedule is switched off in GCP (`DATASET_VERIFY_CRON=off`). The worker exposes a health endpoint because Cloud Run services must listen on a port.
- **(chosen by Claude)** Two database users: `praxis_migrator` owns the schema and runs migrations; `praxis_app` gets only runtime grants, with no UPDATE/DELETE/TRUNCATE on append-only tables. Both use password auth from Secret Manager (IAM database auth can come later).
- **(chosen by Claude)** Memorystore uses AUTH on private service access, without in-transit TLS, to avoid shipping a custom CA to BullMQ. It has no public address.
- **(chosen by Claude)** The load balancer routes `/api/*` on the console and candidate hosts to the API, so session cookies stay first-party; `api.<domain>` serves webhooks and RL Gym. Cloud Armor applies OWASP rules, a per-IP rate limit and adaptive DDoS protection. reCAPTCHA bot management needs a site key and is left for later.
- **(chosen by Claude)** Production images are built from the release tag (the same commit that passed staging) into the production registry; images are not copied between projects.
- **(chosen by Claude)** CI runs the same docker compose stack as local development. `terraform plan` runs with a separate read-only planner identity; applies are done by an operator.


## Demo deployment (owner request, 27 Sep 2026)
- The owner chose a demo environment with mocks to click through the whole flow on GCP. `APP_ENV=demo` lets production builds use the local mocks (simulated Google sign-in and identity check, rule-based AI, in-memory email) only with their own `MOCK_SECRET`; `PRAXIS_DEMO=1` shows the mock sign-in and a demo banner on every page. Real staging and production still refuse mocks.
- **(chosen by Claude)** The demo is deployed by `infra/demo/deploy-demo.sh` (gcloud + Cloud Build) on default `run.app` URLs, because there is no domain yet. It is not the staging/production path, which stays Terraform plus GitHub Actions.

## Demo feedback (owner, 27 Sep 2026)
- **Shorter profile chat (owner choice):** the default policy asks six questions: focus (tap), roles with dates, level of responsibility (tap), jurisdictions (tap), one combined question on the pool's published requirements, and one generic example case. At most one follow-up. A plain answer fills that question's own fields as proposals the SME confirms; tap-to-choose questions only take the listed options this way. Availability and conflicts are asked once, in onboarding. Each published opportunity keeps its own question set, so the PM republishes to use the new default.
- **Bold brand look (owner choice):** Plus Jakarta Sans; gradient hero bands; cards with depth; coloured status pills; tap chips; a journey stepper on candidate home and status; a navy console header; the console home shows what is waiting per role.
- **(chosen by Claude)** Pages a role can't use now say so ("This page is for Reviewers and Admins; you're signed in as …") instead of a bare 404, and explain that one browser holds one sign-in.

- Demo project has no country filter (chosen by Claude, owner approved 27 Sep 2026). The demo setup used to create
  "KYC authoring demo" with a required UK-only filter, which silently excluded a selected expert in India from
  matching. The live demo's filter was removed once, with an audit event `project.filters.demo_override`; the setup
  script no longer adds it.

## M9 Task drafting and MCP tool recording (owner-approved spec, 27 Sep 2026)
Owner choices: tools recorded as MCP; both an in-app AI interview and transcript upload; uploaded files kept
privately with the task (never in the dataset); build M9 before the tester package.
- **(chosen by Claude)** Author routes live under `/me/tasks/:id/...` like the rest of the workbench (the spec's
  `/workbench/...` placeholder paths were aligned in `docs/TASK-DRAFTING.md`).
- **(chosen by Claude)** The interview is eight fixed, tap-first questions built from the slot; the model's job is the
  draft. Fixed questions make every author's experience the same and cost nothing per question.
- **(chosen by Claude)** Drafting needs at least one file or three interview answers. One draft runs at a time per
  task; the editor pauses while it runs and reloads when it lands, so nothing typed is lost.
- **(chosen by Claude)** "Draft all" never replaces confirmed sections; redrafting one section clears its confirmation.
  Editing a confirmed section keeps it confirmed; the Reviewer sees "edited by the author" or "unchanged from the draft".
- **(chosen by Claude)** Up to 5 files per task; PDF, DOCX, TXT, VTT, SRT; 10 MB each; type from the bytes. Image-only
  PDFs are refused (no OCR in v1).
- **(chosen by Claude)** Likely real identifiers in a file are shown to the author with the values masked; the raw values
  are passed to the drafter as forbidden and scrubbed from its output. The file itself is not blocked, because a
  public document can contain example numbers; the Reviewer sees the count.
- **(chosen by Claude)** Drafter: Claude on Vertex (`claude-opus-5`, one retry on `claude-opus-4-8` after a refusal),
  structured JSON output, adaptive thinking, streamed. Its output is sanitised to the KYC schema, the MCP catalog and
  allowed values; unknown tools are dropped and tool steps without a recorded call become reasoning steps.
- **(chosen by Claude)** Tool arguments are text values checked against each tool's `inputSchema`. Old tasks' free-text
  input becomes the tool's main argument. Two recorded calls with the same tool and arguments are an error (replay
  could not tell them apart). A tool step uses its recorded call's arguments.
- **(chosen by Claude)** The MCP catalog (`GET /mcp/kyc/tools`) is for Admin, PM, Reviewer and the RL Gym key;
  authors see the same catalog inside the workbench. The replay bundle is for Admin and RL Gym.
- **(chosen by Claude)** Dataset records carry `provenance` (source kinds and SHA-256, interview count, draft runs,
  section confirmations, MCP catalog version). It is included in the content hash only when present, so records
  written before M9 verify unchanged.
- **(chosen by Claude)** A reference replay server (`packages/mcp-replay`) is provided for testing; it does not define
  how RL Gym runs tasks.
- **(chosen by Claude)** A project still needs at least one demographic filter to be submitted (M2 rule). The demo
  project uses a *preferred* country filter (GB or IN) so it excludes nobody.
- **(chosen by Claude)** Found while testing for India: the time-zone list used older IANA names (Asia/Calcutta).
  It now lists current names (Asia/Kolkata, Asia/Kathmandu, Asia/Yangon, Asia/Ho_Chi_Minh, Europe/Kyiv, America/Nuuk)
  and maps the older names browsers may report.
- **(chosen by Claude)** Hardening before external testing: the apps send a Content-Security-Policy (self, plus Google
  sign-in in the candidate app; inline scripts allowed because Next.js inlines its bootstrap), HSTS outside local dev,
  X-Frame-Options DENY, nosniff, a referrer policy and a permissions policy, and no longer send X-Powered-By. API
  responses add nosniff, DENY, no-referrer, `default-src 'none'` and `Cache-Control: no-store` (Swagger UI at /docs
  keeps its scripts). A nonce-based CSP without 'unsafe-inline' is left for later.

## Tester package, defect process and test environment (owner request, 27 Sep 2026)
Owner choices: agent pull requests need a human merge; a separate test environment with real Claude on Vertex.
- **(chosen by Claude)** Test environment `adi-praxis-test-0928` ("ADI Praxis Test") is the demo deployment with
  `PRAXIS_VERTEX=1`: real Claude and embeddings; simulated Google sign-in, identity check and email (testers cannot use
  real identity checks). The banner says "Test environment" and shows the build.
- **(chosen by Claude)** Test cases live as data (`docs/testing/data/*.mjs`); `node docs/testing/build.mjs` generates
  the Markdown, the CSV (UTF-8 with BOM for Excel), the decision register and the API reference, and fails on unknown
  decision ids.
- **(chosen by Claude)** Proposed performance targets for testing (the SPEC only fixes the 2 s match): LCP ≤ 2.5 s on
  broadband and ≤ 4 s on Fast 4G; saves and decisions ≤ 2 s; W06 checks ≤ 5 s; chat reply ≤ 15 s; full draft ≤ 90 s;
  one section ≤ 45 s; pages ≤ 1.5 MB.
- **(chosen by Claude)** Nightly schedule in IST: agent 01:00, build and deploy 02:00, only if `main` changed; testers
  avoid 01:45–02:30. At most 5 issues per night, two at a time.
- **(chosen by Claude)** Agent pull requests say `Issue: #N` (not "Fixes") so issues stay open until a tester comments
  `/verified`; `/failed` reopens. The agent authenticates to Vertex with its own service account that can only call
  Vertex AI; the deployer account can build and deploy but not read data.
- **(chosen by Claude)** Security findings go to private GitHub advisories and are never given to the agent.
- **(chosen by Claude)** Found while writing the tests and fixed: an Admin could remove their own Admin role (now
  refused, like disabling yourself); Indian mobile numbers (+91 98765 43210) were not detected by the sensitive-data
  and synthetic-data scans (now detected).

## Release 1.0 and M10 SME supply (owner, 28 Sep 2026)
- `release/1.0` cut from `main` at `9ef51ef`; testers test 1.0; new work continues on `main`. Tester defects are fixed on
  `release/1.0` and forward-merged into `main` (`docs/RELEASES.md`).
- M10 (`docs/SME-SUPPLY.md`): partners supply candidates through a Praxis Partner API; training and certification stay in
  Praxis; tiers Expert, Reviewer, Annotator; launch domains banking, healthcare, marketing.
- Payer at launch: US entity for all SMEs including India; RazorpayX through the Indian subsidiary once operational
  (~26 Oct 2026). Partner model: certified-candidate fee. Retainers: Experts only, December 2026.
- Pay runs and tier promotions approved by the owner until the operations lead joins.
- Web application first; mobile app later as an add-on. M10 candidate screens are desktop web, usable in a phone browser.
- Signed off 28 Sep 2026: UI (using the existing Praxis design throughout) and payment integration (Trolley at launch).
- Course and certification are generated by an LLM from the guidelines only, one per tier (Expert, Reviewer, Annotator),
  harder by tier, with dynamic per-candidate test forms (equivalent, never identical); human approval before publish
  and human confirmation of any model-graded written answer (`docs/SME-SUPPLY.md` section 7).
- Owner answers for the overnight build (28 Sep 2026) are in `docs/SME-SUPPLY.md` section 0; the runbook is `docs/M10-BUILD.md`.

## M10 SME supply, certification and payments (build pre-approved by the owner, 28 Sep 2026)
Spec: `docs/SME-SUPPLY.md` (section 0 owner decisions). Runbook: `docs/M10-BUILD.md`. Status: `docs/M10-STATUS.md`.

### M10a Foundations, partners and requisitions
- **(chosen by Claude)** Each slice has its own migrations (`…_m10a_…`, `…_m10b_…`, `…_m10c_…`) rather than one migration
  for all of section 9, so each slice commits green on its own.
- **(chosen by Claude)** `SME_SUPPLY_ENABLED` (default false) gates registration: with it off, no M10 route is
  registered (404), no M10 event handler or job is scheduled, and no menu item is shown. A requisition also needs the
  project's own switch (`POST /projects/:id/sme-supply`). JD matching keeps working on switched-on projects in v1.
- **(chosen by Claude)** Partner portal users are a third session audience (`PARTNER`, cookie `praxis_partner`) on the
  existing Session table; partner API clients get short-lived opaque bearer tokens (1 hour, stored as SHA-256) from
  `POST /partner/v1/oauth/token` (form, JSON or HTTP Basic). Audit actor type `PARTNER` was added.
- **(chosen by Claude)** Partner webhook signing secrets are stored encrypted (AES-256-GCM with `M10_ENCRYPTION_KEY`),
  not hashed as section 9 says, because the platform must read them to sign each delivery. Signatures follow the RL Gym
  format: header `Praxis-Signature: t=<unix>,v1=<HMAC-SHA256("<t>.<raw body>")>`. Deliveries retry 8 times (30 s × 4ⁿ)
  from a worker job every 30 s; replays reuse the event id so partners can deduplicate.
- **(chosen by Claude)** The partner-facing candidate id is the submission id; internal candidate ids never leave the
  platform, so one partner can never correlate another partner's submissions.
- **(chosen by Claude)** Ownership: the first valid submission owns the person for 12 months while it is active. When it
  ends (withdrawn, expired, or "not met" confirmed by a Validator) a 90-day cool-off applies to every channel. The
  owner may put the same person forward for other requisitions. Duplicate reasons never name the owner.
- **(chosen by Claude)** Duplicate matching: normalised email (lower case; Gmail dots and "+tags" ignored), then
  normalised phone (Indian numbers without a country code get +91), then — when the invite is accepted — the signed-in
  account (verified identity). An account already owned through another partner turns the new submission into a
  duplicate.
- **(chosen by Claude)** A direct application (careers page) from someone a partner already owns stays credited to
  that partner (their ownership and fee terms apply).
- **(chosen by Claude)** Every submission is invited at once, whatever the requirement screen recommends; the screen is
  advice for a Validator, who alone can confirm "not met" (bulk confirmation supported). Sandbox submissions are never
  emailed; their progress is simulated with `POST /partner/v1/sandbox/candidates/:id/simulate`.
- **(chosen by Claude)** Invites last 7 days with a reminder on day 3 (hourly worker job). The invite link opens the
  candidate app at `/partner-invite/<token>`; after Google sign-in it starts (or resumes) the FLOW 2 application for the
  requisition's opportunity, which must be published.
- **(chosen by Claude)** The partner-visible history (`CandidateStateEvent`) is append-only in the database (trigger
  and revoked UPDATE/DELETE), like the M6 tables.
- **(chosen by Claude)** "Validator" replaces "Reviewer" for the internal role in every console and candidate-app text
  and API message; the enum, routes and code names keep REVIEWER/review. Shared `roleLabel()` and `ROLE_LABELS`.

### M10b Guidelines to courses and certifications
- **(chosen by Claude)** Guidelines are uploaded per package (domain + task family) as a new version (PDF, DOCX,
  Markdown or text, up to 10 MB), stored privately, and split into cited sections `S1…Sn` (headings, else paragraph
  groups). One package serves all three tiers; each tier gets its own course, blueprint and families from the same
  version. Generation runs as a worker job (`guidelines.generate`), never in a request.
- **(chosen by Claude)** Anything generated without a valid section citation is dropped. Every generation run records
  its model, prompt versions and token usage. `CERT_MODEL` (default `claude-opus-5`) writes knowledge, courses,
  blueprints and families; `CERT_BULK_MODEL` (blank = `CERT_MODEL`) words instances and solves them independently.
- **(chosen by Claude)** Correct answers are never written by a model. Each item family declares a variable schema and
  an answer rule in a small rule language (threshold, all-of, lookup, select, order, planted errors, written); the
  platform samples variables and derives the key. Keys are stored encrypted and never reach the candidate app.
- **(chosen by Claude)** The four checks per instance are: (1) the rule produces a valid key; (2) an independent solve
  without the key matches it; (3) the cited section supports the answer; (4) the estimated difficulty is inside the
  family's band. An instance whose stem is a near-copy (cosine ≥ 0.97) of an earlier one of the same family is also
  refused. A failed instance is kept as DISCARDED (with its check results) and regenerated, up to 3 tries per request;
  after 5 consecutive failures the family is FLAGGED and cannot be approved until an Admin edits it.
- **(chosen by Claude)** Nothing is served until an Admin approves the tier's course, blueprint and every family (with
  at least one valid sample) and publishes the tier. Expert-tier families also need a Validator's approval until the
  domain has two certified Experts, then an Expert's. A published tier cannot be edited or regenerated; that needs a new
  version.
- **(chosen by Claude)** Test forms are assembled ahead of time (a buffer of 2 per published blueprint, worker job
  every 5 minutes, or on demand if the buffer is empty) and used once. Each instance is served to exactly one person
  (`servedTo`), so two candidates never share an instance and a retake never repeats one.
- **(chosen by Claude)** The course unlocks module by module; a module completes when its quiz scores at least 80%.
  The test opens after the last module. Each attempt needs a new selfie check (a Stripe Identity session with a
  matching selfie; the mock locally and in tests). Only the provider reference and the result are stored.
- **(chosen by Claude)** Objective items are scored against the derived keys; trajectory reviews count planted errors
  found. Written answers get a model grade as a recommendation only; every written grade needs people to confirm it
  (1 confirmation; the Expert authoring task needs 2: an Admin and a Validator until the domain has two certified
  Experts, then two Experts not linked to the candidate's partner). The result is decided only when every confirmation
  is in, so a model score alone never passes or refuses anyone. The confirmation that completes the review decides the
  result in the same transaction.
- **(chosen by Claude)** A failed attempt offers a retake after 48 hours; the third failed attempt goes to a person
  (Validator or Admin), who can certify, decline, or allow another retake. Candidates see pass or fail and a band per
  section (Strong, Meets, Developing, Below), never items, answers or keys. Integrity signals (paste, focus changes)
  are logged for reviewers and never fail anyone by themselves. Tests past their deadline (plus 1 minute) are submitted
  with the saved answers by a sweep every 10 minutes, which also expires certificates after 12 months.
- **(chosen by Claude)** Passing certifies for 12 months, starts standing on PROBATION (append-only `SmeStanding`),
  tells the supplying partner (`candidate.test_passed`, `candidate.certified`) and completes the C07 checklist when
  the new "Guidelines course and certification" item was the last one open. The candidate cannot tick that item.
- **(chosen by Claude)** Healthcare Experts upload a licence (number, issuing body, certificate file); a Validator
  confirms it. A passed test waits in review until the licence is confirmed.
- **(chosen by Claude)** Candidate test endpoints are rate-limited per candidate session, not per IP, because
  candidates in one office share an address.
- **(chosen by Claude)** Partners see a requisition's guidelines summary (package name, version, section headings) and
  course outline (module titles, number of questions, time limit) once the tier is published; never items, answers or
  pass rules.

### M10c Payments
- **(chosen by Claude)** The pay route is set per requisition: `DIRECT` (default; Praxis pays the SME, payee set-up
  is a C07 checklist item) or `VIA_PARTNER` (the partner pays its people; no payee, no earnings in Praxis).
- **(chosen by Claude)** Rate cards are versioned and never edited: a change is a new version of the same name, and a
  requisition is linked to one version. Per-task rates by task type (Authoring, Annotation, RL review), in USD or INR.
  An entry records the rate-card version it was priced at.
- **(chosen by Claude)** Earnings are written when a person accepts a task (the existing `task.accepted` event, which
  is the spec's `task.approved`), dated at the acceptance, exactly once per task (unique source), for SMEs who came
  through a DIRECT requisition on that project. `rl_review.accepted` and `hours.approved` are not built: in this
  platform FLOW 4 reviews are done by internal Validators (not SMEs), and there is no hours tracking yet. The ledger
  kinds `RL_REVIEW` and `HOURS` exist for when they are.
- **(chosen by Claude)** `EarningEntry` and `PartnerFeeEntry` are append-only in the database (trigger plus revoked
  UPDATE/DELETE, as for the M6 tables). A correction is a `REVERSAL` entry pointing at the original; an entry is
  reversed at most once and a reversal is never reversed. Only Finance or an Admin reverses. No foreign key points at
  these tables (Postgres foreign-key checks need UPDATE on the referenced table).
- **(chosen by Claude)** Pay runs: one per client per week (Monday 00:00 UTC to the next Monday), drafted by a worker
  job on Mondays or by Finance/PM. One payout item per SME and currency. Held (reported, not submitted): SME account
  not active, an open hold (dispute or fraud flag, placed by Finance, Admin or a Validator), standing SUSPENDED, payee
  not READY. Balances under USD 10 / INR 500, and held, failed or returned amounts, carry into the next run.
- **(chosen by Claude)** Approvals: a PM (or Admin) confirms, then a FINANCE user approves. Above
  `PAYRUN_SECOND_APPROVAL_ABOVE` two different Finance approvers are needed; until that is set, every approval is
  flagged `singleApprover: true` in the audit log (and `sameAsConfirmer` when the same person confirmed). A Finance user
  who is paid in the run (matched by email) cannot approve it. Only Finance submits; submission re-checks payees and
  sends each payment with a stable idempotency key, so a retried submit pays nobody twice. Approved runs can be
  cancelled and rebuilt; submitted runs cannot.
- **(chosen by Claude)** Provider webhook `POST /api/v1/integrations/trolley/webhook`: signature on the raw body with a
  5-minute tolerance, one receipt per provider event id (duplicates return `duplicate: true`), events from the other
  mode (test vs live) are recorded and ignored. Payment statuses only move forward (SUBMITTED → PAID/FAILED/RETURNED,
  PAID → RETURNED); FX (payout currency, rate, amount) is stored from the provider. A run completes when every item is
  final.
- **(chosen by Claude)** Reconciliation runs daily for the previous UTC day (and on demand): every mismatch between the
  provider's settlement report and our items becomes an open exception — unknown payment, amount/currency mismatch,
  status mismatch, or a payment we marked PAID that is missing from the report. Finance resolves each with a note.
- **(chosen by Claude)** Partner fees: one entry per certified candidate (event `cert.certified`) for the partner that
  supplied them, at the partner's fee terms (`PUT /partners/:id/fee-terms`, Admin). Without agreed terms the entry is
  written at zero with the note `NO_FEE_TERMS` so Finance sees it. Statements are built monthly (worker job, and on
  demand) per partner and shown in the partner portal with the partner's own candidate ids.
- **(chosen by Claude)** New internal role `FINANCE` (label Finance). Payee data in Praxis is provider, reference,
  status and payout currency only.

### UI usability: required markers, grouped menu, Support Bot (owner, 28 Sep 2026)
Spec: `docs/SUPPORT-BOT.md`. Owner chose: bot in the console and partner portal only; it answers from the screen, the
help pack and the user's own data; required markers on every screen of all three apps; built on `m10-sme-supply`.
- **(chosen by Claude)** Marker: a red asterisk after the label plus one "Fields marked * are required." line per form;
  the control carries `required` or `aria-required`. The API schema decides what is required.
- **(chosen by Claude)** Menu groups: Home; Projects (Projects, Templates, Requisitions); Reviews (Applications, Task
  reviews, RL reviews, Identity reviews, Conflicts); Certification (Guidelines, Certification reviews); Partners;
  Payments; Admin (Users, Taxonomy, Terms, Failure codes, API clients). A group link opens its first page.
- **(chosen by Claude)** The bot's record lookup replays the read-only API call for the page with the user's own
  session, so permissions are exactly the user's; refused calls attach nothing; secret-looking keys are removed.
- **(chosen by Claude)** Model `claude-sonnet-5` (`SUPPORT_MODEL`) for fast, low-cost answers; mock locally. Questions
  are not stored; 20 per minute per session; last 10 turns sent back each time.

### Release 1.1 test build preparation (28 Sep 2026)
- **(owner)** After the 1 PM CDT merge, `main` replaces release 1.0 in the tester environment (`docs/RELEASES.md`,
  `docs/releases/RELEASE-1.1-TEST-BUILD.md`).
- **(chosen by Claude)** In the test/demo environment (`APP_ENV=demo`, email simulated) a partner who submits a live
  candidate sees the invite link on screen ("Test environment: invite link"; `inviteLinkForTesting` in the Partner API
  response). Production never returns it; the link is only emailed.
- **(chosen by Claude, defect fix)** An invite belongs to one person: once an account is linked to it, any other account
  that opens the link gets 409 `INVITE_TAKEN` and the candidate record is not reassigned. The original person can open
  it again. (Found while writing TC-PTR-015; the M10a test had asserted the wrong outcome.)
- **(chosen by Claude)** `infra/demo/deploy-demo.sh` gains `PRAXIS_SME_SUPPLY=1` (flag on for all services, M10 test
  data: `finance@praxis.demo`, partner portal login `partner@praxis.demo`, a rate card and an open requisition); the
  nightly build sets it. Issue forms gain the Partner and Finance personas and labels for the new areas.

### M10d Screens
- **(chosen by Claude)** Every M10 screen reuses the existing console and candidate-app layouts, tokens and component
  classes (`card`, `hero`, `pill-*`, `btn-*`, `chip`); no new visual style and no new dependencies. The sign-off
  prototype was used for flow only.
- **(chosen by Claude)** The partner portal is a separate route tree in `apps/web` (`/partner/login` and a
  `/partner/(portal)` group with its own layout, header and nav), so the console layout never handles partner
  sessions. Partner API v1 stays on the API host (`/partner/v1`); the web host's `/partner/*` is the portal.
- **(chosen by Claude)** Console menu items for M10 (Requisitions, Certifications, Guidelines, Partners, Payments) and
  the candidate app's Certifications and Payments links appear only when `SME_SUPPLY_ENABLED` is set in that app's own
  environment. Reached directly with the flag off, the pages say SME supply is not switched on (the API returns 404).
- **(chosen by Claude)** Candidate test player: one question at a time with a question map and countdown; answers
  autosave (1.5 s after a change, retried while offline); integrity events are batched every 5 s and the candidate is
  told they are logged and never fail anyone on their own; the test submits itself at the deadline. Ordering items use
  keyboard-accessible Up/Down buttons (no drag and drop).
- **(chosen by Claude)** The C07 checklist's certification and payment items show their status and link to the course,
  test or payment page; they have no acknowledge button ("Completes automatically").
- **(chosen by Claude)** Starting a test after a real Stripe selfie check does not need the session reference in the
  return URL: the API uses the latest selfie check the candidate started for that certification.
- **(chosen by Claude)** Local development and the demo: the simulated payout page completes payment set-up through
  `POST /me/payee/mock-complete`, which exists only when the payout mock is in use.
- **(chosen by Claude)** Written grades in the console show the model score as "Recommendation — you decide"; the
  Expert queue in the candidate app asks the Expert to type their own score.
- **(chosen by Claude)** Playwright smoke tests (`e2e/m10.spec.ts`) cover the partner submit flow, a candidate's
  course → test → result, and a pay run from build to submission. Steps that are a person's FLOW 2 decision or a
  fixture (selection, a payable SME) are set by `apps/api/scripts/e2e-m10.ts` against the e2e database only. The e2e
  set-up now also runs the worker and points storage at the local GCS emulator.

### Release 1.1 test build deployment (30 Sep 2026)

- **(owner)** Testers report in a separate private repository, `vasudevansundarababu-dev/adi-praxis-testing` (no
  application code; tester guide, test cases, decision register, issue forms, labels, `/verified` and `/failed`).
  Created by `infra/test/create-tester-repo.sh`; testers get the Triage role. Tester decision D-PR-04.
- **(owner)** `m10-sme-supply` is fast-forwarded into `main` (no pull request) on 30 Sep and deployed to
  `adi-praxis-test-0928` as `test-1.1-20260930`; testing starts Thursday 1 Oct, 09:30 IST.
- Open: the nightly defect agent still reads issues in the code repository only. Until it is pointed at
  `adi-praxis-testing`, tester defects are fixed by developers.

### User guide, test-case audit and demo videos (1 Oct 2026)

- **(owner)** The user guide lives in `docs/user-guide/` (one chapter per role, plus roles, user IDs and admin
  functions) and is also built as a PDF (`node docs/user-guide/build-pdf.mjs` → `out/user-guide/`). The existing test
  cases are audited and extended rather than replaced. The demo videos are recorded on the testers' environment.
- **(chosen by Claude)** The guide documents release 1.1 as built. Where the build has no screen (user management,
  audit log, dataset, SME standing) the guide says so and gives the API, instead of describing screens that do not
  exist. Passwords are never written in the guide; it points to Secret Manager.
- **(chosen by Claude)** Demo videos are scripted Playwright recordings (`e2e/demo-videos/`) with on-screen captions,
  a visible cursor and title cards, and no voiceover. They are re-runnable for each release. The MP4s are written to
  `out/demo-videos/` and are not committed, because they are large. Data the videos create is named `[Demo video] …`.
- **(chosen by Claude)** The video story uses two experts. Asha applies directly and writes a task. Ravi comes through
  a partner and takes the certification. Answer keys stay on the server, so a scripted candidate cannot be sure to
  pass, and a non-certified requisition applicant cannot be assigned work. The certification result shown is whatever
  the script's answers earn. Steps that are not the point of a clip are done off camera through the same UI or API: the
  second expert's profile and onboarding, approving the remaining knowledge items and item families, and learning
  module-quiz answers.
- **(chosen by Claude)** The videos are rehearsed on a local copy of the demo environment
  (`e2e/demo-videos/local-stack.sh`: its own database `praxis_video` and ports 3500/3501/4500), so a running
  `pnpm dev` is not disturbed.

### Console user management and temporary passwords (2 Oct 2026)

- **(owner)** Admins create console users, and partner portal users, from the console and give them a password. Each
  person changes it at their first sign-in. 1Password is integrated later.
- **(chosen by Claude)** Praxis generates the temporary password (16 characters from an unambiguous alphabet, about 80
  bits, shown as four groups). It is shown to the Admin once, like API keys. It is stored only as an argon2 hash and is
  never returned on an idempotent replay, written to the audit log or emitted in an event. It is **not emailed**: the
  tester rules forbid passwords in email, and the Admin passes it on through a password manager. The 1Password
  integration slots in at that "copy" step.
- **(chosen by Claude)** While a user has a temporary password, the API refuses everything except "who am I",
  sign-out and change-password (403 `PASSWORD_CHANGE_REQUIRED`). This is enforced in the RBAC hook, not only by
  redirecting in the UI.
- **(chosen by Claude)** A password reset issues a new temporary password and signs the person out everywhere. Admins
  cannot reset their own password; they use Change password. Changing your password signs out your other sessions.
  New passwords need at least 12 characters, must differ from the current one, and must not contain the email name.
  NIST SP 800-63B favours length over composition rules, so there are no composition rules.
- **(chosen by Claude)** Admin → Users also gets Edit roles and Disable / Enable, so user management no longer needs
  the API. Partner portal users get Reset password and Disable / Enable, closing the "cannot disable a portal user"
  gap.
- **(chosen by Claude)** An Admin may still set a known password through the API, with `requirePasswordChange` on by
  default. Test fixtures and the shared demo account `partner@praxis.demo` turn it off. The shared demo console
  accounts are created by the seed and demo job, not the API, so they are unaffected.

## QA environment for authoring v2.1 waves (10 Nov 2026)

- **(owner)** Wave builds reach QA through `main` (option A). Development builds and tests each wave on
  `feat/authoring-v21`, then merges it to `main` through a pull request with CI green and owner approval. The QA
  build and deploy (Nightly build, scheduled or on demand) then takes current `main`. The pipeline is unchanged, and
  no branch builds go to QA. Consequence: the Saturday staging build also takes whatever waves are on `main`.

## Authoring v2.1 (owner-approved build, 10 Nov 2026)

Plan: `docs/authoring/AUTHORING-V2.1-PLAN.md`. Source: handover v2.1, chapters 00-18.

- **(owner)** Build in template waves: Wave 1 (5 templates) Wed 11 Nov, Wave 2 (3) Fri 13 Nov, Wave 3 (3) Sun 15 Nov,
  weekends included. Each wave ends end to end: author, review, export, Anvil import. The OpenHands
  `AUTHORING-V2-PLAN.md` is not used.
- **(owner)** A live Vertex session in QA is mandatory for every wave. Automated tests keep the mocks (CLAUDE.md rule 5).
- **(chosen by Claude)** Graph wire id `praxis.workflow_graph.v1-proposed` until Anvil allocates one; it never reuses
  `praxis.anvil.task.v1/v2/v3`.
- **(chosen by Claude)** Execution semantics for checks: non-choice nodes fan out to every successor; decisions take one
  branch (each condition, plus mandatory `else` and `unknown`); human steps take `responded` or `timeout`. Every cycle
  closes through a declared loop with a limit (1-50) and an exhausted exit outside the loop. Each artifact has one
  producer (no last-writer-wins). These are recorded in `contracts/praxis/workflow-graph/README.md` for Anvil.
- **(chosen by Claude)** Agent projection keeps decision outcome labels but removes their predicates, rubric bindings,
  private artifacts and future evidence.
- **(chosen by Claude)** All templates are `SINGLE` agent mode for now, KYB included, so every wave exports end to end;
  `MULTI` is switched on per template once Anvil can run multi-agent graphs. Overrides the earlier "KYB = MULTI" idea.
- **(owner, 10 Nov)** The QA chatbot runs on Claude Sonnet 5.5 (`claude-sonnet-5-5`) for cost, Haiku 5.5 as the cheap
  backup. Google denied the Claude quota on Vertex, so until the appeal succeeds QA uses Gemini through the same
  setting: `AUTHORING_MODEL=gemini:gemini-3.8-flash` (gemini-2.5-flash returns 404 in the QA project). Same prompt, proposal schema, guards, daily cap and logging.
- **(chosen by Claude)** The provider is a prefix on `AUTHORING_MODEL` (`gemini:` or `claude:`, bare = Claude) rather than
  a second setting, so one value fully describes the chatbot model. The Gemini path reuses the meta-compiler's
  `generateContent` caller (no new dependency). The chatbot request sends no thinking, tool_choice or sampling
  parameters, which Sonnet 5.5 rejects.
- **(chosen by Claude)** Existing KYC `dependsOn` steps are not migrated into graphs. A graph is a new optional part of
  the task output; legacy outputs stay readable and unchanged.

## Anvil project policy manifest v1 emitter (authoring v2.1 wave 1, 10 Nov 2026)

Anvil's contract `praxis.anvil.project_policy.v1` (`contracts/anvil/project-policy-v1/`) is used unchanged. Praxis has
no field for several Anvil concepts, so the emitter maps conservatively. Details and endpoints:
`docs/integrations/ANVIL-PROJECT-POLICY-V1.md`.

- **(chosen by Claude)** **Source project.** `source_project.id` is the Praxis project UUID (the same value as
  `source.project_id` in every `praxis.anvil.export.v1` envelope, so the two can be cross-checked). `name` is the
  project name. `version` is content-addressed: the sha256 of the manifest without that field. The same id and version
  therefore always mean the same content, and any change (new rule set, new approved record, correction) gives a new
  version. Praxis has no project version of its own that changes with all of these. *Owner/Anvil to confirm.*
- **(chosen by Claude)** **Policy granularity.** One Anvil policy per (published rule set version, cited policy document
  version). `policy_id` is the Praxis `PolicyDocument` id (stable across document and rule-set versions); `version` is
  `rs<rule set version>.d<document version>`. Both parts are immutable in Praxis, so a policy id+version can never
  change content. `title` is the document title; `source_id` is the document version id.
- **(chosen by Claude)** **Which rules.** Only rules in published `ProjectRuleSet`s (Reviewed rule versions). Draft,
  Needs definition and Excluded rules, unpublished documents and SME task-source uploads are never exported. A rule sits
  under the document version of its requirement citation (the `supports` one first); review guarantees one exists. A
  rule citing several documents is exported once, under that citation, not duplicated.
- **(chosen by Claude)** **Rule fields.** `rule_id` is the Praxis rule key when it matches Anvil's id pattern, else
  `rule-<rule uuid>`. `requirement` is the reviewed requirement text only: title, applicability, exceptions, evidence
  needs, verification hints and task changes are not exported. `source_location` is a locator only ("document version
  1: page 3; lines 4-6; section 2"), never quoted source text.
- **(chosen by Claude)** **Severity.** Praxis rules have no severity (`required` is a publication gate and is mutable on
  the rule, not part of the frozen rule set). Every rule is exported as `high`: not `critical` (no evidence that a
  breach is a hard failure) and not lower (that could hide a real breach). *Owner to decide whether Praxis should
  capture severity per rule.*
- **(chosen by Claude)** **Visibility.** `agent_visible` → `agent_instruction`; `evaluator_only` → `evaluator_only`.
  Nothing else is ever placed in an `agent_instruction` rule: no reference answers, rubric criteria or answer keys,
  private evidence, evaluator-only text or task-change text.
- **(chosen by Claude)** **Rubric and failure-mode links.** Omitted: Praxis does not link policy rules to rubric
  criteria or failure modes, and inventing links is not allowed.
- **(chosen by Claude)** **Project defaults.** The policies of the latest published rule set. Praxis rule sets use
  inheritance mode `ALL_TASKS`, which is exactly "applies to every task by default"; any other mode blocks the export
  (`UNSUPPORTED_INHERITANCE_MODE`).
- **(chosen by Claude)** **Task bindings.** One per current approved record of the project that carries an executable
  contract (`output.praxisContract`); superseded records are left out, so a corrected task is bound once, at its latest
  version. `task_id`/`task_version` come from the contract; `payload_sha256` is computed by the same code as the
  praxis-contract export (`apps/api/src/dataset/praxis-export.ts`). `policy_refs` are the policies of the rule set the
  task's own frozen policy snapshot used (the submission the review approved). `excluded_project_policy_refs` lists
  every current default not in `policy_refs`: a task frozen under an older rule set excludes the newer defaults, and a
  task approved with no snapshot (the project had no rule set then) excludes all of them. Nothing is applied to a task
  that its author and reviewer did not see.
- **(chosen by Claude)** **Task changes.** Clarifications and stricter constraints cannot be expressed in the v1
  manifest; the task is still bound to its base policies (they stay in the existing per-task sidecar). An exemption
  would make Anvil penalise allowed behaviour, so any bound task whose snapshot has an exemption blocks the export
  (409 `TASK_EXEMPTION_NOT_REPRESENTABLE`). *Owner/Anvil to decide how per-task changes should travel.*
- **(chosen by Claude)** **Sources.** Each cited document version is one source at
  `policies/<document id>/v<version>.<pdf|docx|txt|md>` with its stored size and sha256 and its exact original bytes.
  `media_type` comes from the detected format (Praxis stores `text/markdown; charset=utf-8`; Anvil's enum has no
  parameters).
- **(chosen by Claude)** **Invalid state is never served.** The emitter runs the shared validator (schema, semantic
  checks, source bytes, and binding against the real export envelopes) and answers 409 `PROJECT_POLICY_INVALID` with
  every problem. A record whose own export is blocked (invalid contract, record hash) blocks the manifest too
  (`TASK_EXPORT_BLOCKED`).
- **(chosen by Claude)** **Access and audit.** Admin (any project of the tenant), the project's owning PM, and the
  tenant's `RL_GYM` API client; anyone else gets 403 (wrong role or client kind) or 404 (other project or tenant).
  Every export, source download and blocked attempt writes an audit event (`anvil.project_policy_exported`,
  `anvil.project_policy_source_downloaded`, `anvil.project_policy_blocked`). Nothing else is written.

## Authoring v2.1 Wave 1: template profiles (10 Nov 2026)

- **(chosen by Claude)** All five Wave 1 profiles are agent mode `SINGLE` (owner default, plan §6). Non-KYC field
  contracts are built from `templates/*/task.md` and marked `requires_confirmation`.
- **(chosen by Claude)** Profiles match the catalogue workflow name; the handover's "Noise Cancelling Headphones Launch"
  and "Omnichannel Creative and Locale Compliance" are recorded as `handoverName` only.
- **(chosen by Claude)** A task that already holds legacy generic content keeps the generic editor; only blank or
  profile outputs open the profile editor. No silent migration.
- **(chosen by Claude)** The KYC agent preview keeps its existing view; the KYC profile drives progress, checks and
  projection in shared code, and `kycChecks` stays authoritative at submission.
- **(chosen by Claude)** Anvil contract mapping and blockers: see `docs/authoring/TEMPLATE-PROFILES.md`. Export
  blockers never block submission. KYC criteria gain three optional binding keys (`outputField`, `comparison`,
  `expectedValue`); until the workbench edits them, KYC exports are reported as blocked.

## Authoring v2.1 Wave 2: Expert → PM review route (12 Nov 2026)

Route and rules: `docs/authoring/REVIEW-ROUTES.md`. Owner decisions already taken (plan §6): the same person may be
Expert and PM with two audit events; Expert edits need a reason, and a material edit needs the author to reconfirm.

- **(chosen by Claude)** **Data.** The pending stage lives on the task (`TaskInstance.reviewStage`); stage decisions
  are `TaskReview` rows (already append-only) with `stage`, `contentHash`, `editReason`, `material` and two new
  decisions `PASS` and `EDIT`. PM approval is stored as `ACCEPT` with `stage = PM_APPROVAL`. Chosen over a new table so
  existing readers (author feedback, chatbot feedback) need only a filter; SME → PM rows are untouched (`stage` null).
- **(chosen by Claude)** **Binding.** A decision binds to the submission version and the sha256 of its output (stable
  JSON). It is in force only while that version is the latest with the same hash; any content change is a new
  version, so voiding needs no update to an append-only row. Stale requests get 409 `STALE_STAGE_DECISION`.
- **(chosen by Claude)** **Expert.** A Validator assigned to the project. Admins act as Expert only when assigned (the
  Expert stage is a domain responsibility, not an admin power). On this route the author check applies to Admins too.
- **(chosen by Claude)** **PM approval.** The project's owning PM or an Admin. The PM approves or returns; only the
  Expert rejects (spec: "PM may approve the exact eligible revision or return it").
- **(chosen by Claude)** **Expert edits** are allowed at Expert review and at PM approval (before the PM acts). An edit
  at PM approval voids the pass and goes back to Expert review. The Expert declares materiality explicitly (required
  boolean); the server does not guess it. Material: the task returns to the author (`REWORK`) to reconfirm by
  resubmitting; it does not increment `reworkCount`. Minor: stays submitted at Expert review.
- **(chosen by Claude)** **Checks on an edit.** All task checks re-run on the edited output except the author's own
  attestations (`authoring.*`, `conversation.*` consent and declarations); new possible-real-data flags need an
  explanation (earlier explanations carry over). The duplicate search re-runs; the export contract is recompiled. The
  new version keeps the policy snapshot of the version it replaced.
- **(chosen by Claude)** The one-step decision endpoint refuses two-stage tasks (409 `STAGE_DECISION_REQUIRED`), so a
  Validator cannot accept without PM approval.
- **(chosen by Claude)** Open-slot coverage tags are confirmed by the Expert at pass (the console confirms the author's
  tags; correcting them in the stage panel is left for later). Duplicate decisions are taken by the Expert.
- **(chosen by Claude)** Rework comments on this route can be pinned to a section (any section id, e.g. `S1`, `W04`), a
  graph node or a field path. The one-step route keeps its W01–W06 rule.
- **(chosen by Claude)** PMs see the review queue and task page only for their own two-stage projects; a PM without the
  Validator role still gets 403 on SME → PM tasks, as before. Source-file downloads and the LLM judge panel keep their
  existing access (Validators and Admins).
- **Open (owner):** a field-level Expert editor (the console uses a JSON editor today); whether a PM may also reject;
  whether material edits should be detected automatically (e.g. any rubric or reference change).

### Authoring v2.1 Wave 2: owner answers (11 Nov 2026)

- **(owner)** The PM may reject a task at PM approval, as the Expert may at Expert review (same reasons, audited with
  responsibility PM). The same person may act as Expert and PM; both decisions stay separate.
- **(owner)** Any change to the rubric or the reference answer is a material edit, whatever the Expert declares: KYC
  `rubric` and `solution`; profiled templates S5 (expected work), S6 (outcomes and reference values) and S7 (rubric).
  The task returns to the author to reconfirm; the audit records the declared and the effective materiality and the
  paths that forced it.
- **(owner)** No field-level edit form for Experts: the JSON editor stays.
- **(owner)** Policy sources on the review page move to Wave 3, with SME policy proposals.
- **Open for the owner (12 Nov):** domain confirmation of the three Wave 2 field contracts (Adverse media review,
  Enhanced due diligence, Customer risk rating; gaps listed in `docs/authoring/TEMPLATE-PROFILES.md`), and the owner's
  live Wave 2 session in QA (`docs/authoring/WAVE-2-TEST-NOTES.md`).

## Authoring v2.1 Wave 3: policy proposals, policy sources, open model, 3 templates (12 Nov 2026)

- **(owner)** Wave 3 is built on its own branch `feat/authoring-wave3`, cut from the tip of `feat/authoring-wave2`, while
  Wave 2 waits for its QA deploy; the two are tested together in QA. Nothing pushed; main untouched.
- **SME policy proposals** (handover chapter 07) are a separate bridge, not task-source upload and not the PM/Admin
  policy routes. An SME proposes from their own task; the proposal is `PENDING` until a decision.
  - **Who decides:** a Validator assigned to the project (Expert), the owning PM or an Admin. The plan says "Expert
    reviews"; the PM and Admins may also decide because they can already upload policy directly. The decision records
    the role. An internal user whose email matches the proposing SME cannot decide.
  - **Outcomes:** Accept / Return / Reject, each with a qualification (policy candidate, supporting reference, unrelated,
    unreadable, sensitive) and a reason the SME sees. Only a policy candidate or supporting reference can be accepted.
  - **Accept** copies the original bytes into a new project document version (origin `SME_PROPOSAL`) through the
    existing document service. Nothing becomes a rule until the PM extracts, reviews and publishes it: no new
    publication path.
  - **Intake flags are advice only** (deterministic: unreadable, few requirement words, invoice/statement/marketing
    wording, suspected real data, text addressed to an AI). No automatic rejection; the reviewer decides.
  - **Unreadable files** (scans with no text) and files with suspected real data are kept as pending so the reviewer can
    see them, but cannot be accepted: they are returned for a readable or synthetic copy. Suspected real data is stored
    in Praxis's text reading only redacted; the original file is downloadable by reviewers only.
  - Refused outright as for PM uploads: malware, unsupported format, encrypted, over 10 MB, too many pages, empty.
  - Limits: 10 pending proposals per SME per project; 10 uploads a minute per SME. Re-proposing the same file while it is
    pending returns the existing proposal.
  - The database refuses deleting a proposal, changing its file or owner columns, or changing it after a decision.
- **Retrieval for authoring** returns only rules of the latest published rule set that are agent-visible and in force
  today (effective from/to). This applies to the SME's rules panel, the chatbot view, the model's context and the agent
  preview. It fixed a leak: the chatbot view and the model received evaluator-only rules. PM views, snapshots and
  exports are unchanged. No vector index added: the published rule set is small (chapter 07 "start with the existing
  published project rule set").
- **Policy sources on the review page** show the frozen snapshot when there is one, else the current published set,
  with every rule (evaluator-only labelled), its quoted source, document, version, page/line and hash, the task's rule
  changes and the steps the SME linked; a warning when newer rules were published after the snapshot. Same access as
  the review page.
- **Open model:** `AUTHORING_MODEL=maas:<publisher>/<model>` with `AUTHORING_MAAS_LOCATION`; pilot `gpt-oss-120b`,
  compared with Gemma 4 26B A4B IT in the owner's QA session. Must be enabled in Model Garden in `adi-praxis-test-0928`
  first (`docs/authoring/WAVE-3-TEST-NOTES.md` §4).
- **Templates:** Q4 global paid search query clustering, Fraud-risk/compliance handoffs, Compliance monitoring; agent
  mode Single; field contracts "requires confirmation" (gaps in `docs/authoring/TEMPLATE-PROFILES.md`).
- **Open for the owner:** domain confirmation of the Wave 2 and Wave 3 field contracts; the live QA session for Waves 2
  and 3 together (`WAVE-2-TEST-NOTES.md`, `WAVE-3-TEST-NOTES.md`), including the open-model comparison.
- **(owner, 12 Nov)** QA stays on Gemini through Vertex for the Wave 1–3 sessions. The open-model (Vertex MaaS)
  comparison is deferred until Google approves the Model Garden quota for `adi-praxis-test-0928` (request pending with
  Google Cloud support). Wave 3 sign-off does not wait on it; switching later is a configuration change
  (`AUTHORING_MODEL=maas:<publisher>/<model>`, `AUTHORING_MAAS_LOCATION`) plus the smoke check, no new build.
### Authoring v2.1 Wave 2: owner field-contract answers (12 Nov 2026)

- **(owner)** The drafts' pick lists for Adverse media review, Enhanced due diligence and Customer risk rating are final.
- **(owner)** Adverse media: per-source reliability from a fixed list (high / medium / low / unknown) with a reason; an
  `escalate` recommendation goes to a "Compliance reviewer decides" person step.
- **(owner)** EDD: a graded overall risk rating (low / medium / high / very_high) beside the recommendation.
- **(owner)** CRR: a rating per risk factor (low / medium / high), no weights or formula; a proposed override goes to a
  "Senior compliance approver decides" person step.
- **(owner)** Failing a critical rubric criterion fails the whole task. Exported to Anvil as a hard-failure constraint
  with the criterion's binding (Anvil's `praxis.anvil.task.v1` already has `constraints[].hard_failure`), so no new
  Anvil field is invented.

### Authoring v2.1 Wave 3: owner field-contract answers (12 Nov 2026)

- **(owner)** The drafts' pick lists for Q4 paid search, Fraud-risk/compliance handoffs and Compliance monitoring are final.
- **(owner)** Q4: every query is graded. Built as per-query output.json fields (`q01_intent`, `q01_assignment`,
  `q01_cluster`), at most 20 queries per task (Anvil task v1: no list type, 50 criteria). Generated per-query criteria
  carry 50% of the score (default taken; the owner can change the share).
- **(owner)** Q4: the catalogue's F1 ≥ 0.99 is checked automatically in Praxis on Anvil's results: pairwise clustering
  F1 against the reference, shown to the RL Reviewer as advice. **Needs Anvil:** RL Gym / Anvil must send the run's
  output.json as the new optional `final_output` field on `POST /integrations/rl-gym/review-requests`; without it the
  screen says the score is not available.
- **(owner)** Fraud handoffs: a "Receiving team accepts handoff" person step; fixed lists for fraud indicators and
  compliance concerns (as approved); the common business hand-off is hidden.
- **(owner)** Compliance monitoring: a severity per exception as well as the overall graded severity.

### Help chatbot for authoring v2.1 (owner, 12 Nov 2026)

- **(owner)** The help chatbot must explain these decisions to Authors, Reviewers and Approvers, and be stronger than
  before. Built: an SME Help button and `POST /me/support/ask`; an authoring guide covering every authoring v2.1
  decision; per-template guides generated from the template profiles and workflows; more staff screens recognised;
  Gemini support in QA (`SUPPORT_MODEL`, defaulting to a Gemini `AUTHORING_MODEL`). See `docs/SUPPORT-BOT.md` §4.
- The SME bot never writes task content: it explains fields and decisions only (authoring integrity, as for the
  authoring chatbot).

### Generated job descriptions (owner bug report, 12 Nov 2026)

- **(owner)** Each template has skills. When a PM creates a project, the JD is generated with the template's skills as
  **mandatory** skills, plus the demographic and education profile, so the JD is complete. If the project needs a
  reviewer (route SME → Expert → PM), a **reviewer JD** is generated with the same skills and more years of
  experience. Both go to recruitment.
- **Built (Wave 2 branch, merged into Wave 3):** shared `packages/shared/src/jd-generator.ts` (deterministic, no
  model); API `apps/api/src/projects/generated-jd.ts` runs on project create and every draft edit; new
  `GET /projects/:id/job-descriptions`; wizard step 5 defaults to "Generate from the template".
- **Default (decided, change on request):** experience = the project's Domain experience filter minimum, else
  **5 years**; education = the lowest level the project's Education filter accepts, else **Bachelor's or equivalent
  (ISCED 6)**; reviewer = author + **5 years**. The demographic profile lists every other filter in plain words with
  required / preferred.
- **Default:** the PM may edit the title, responsibilities, pay and location and add skills; the template's skills
  cannot be removed (API 400 `MANDATORY_SKILLS_REQUIRED` and a database CHECK). Requirements re-follow the template and
  the filters on every draft save; title and responsibilities are rewritten only if the template changes.
- **Default:** a generated JD starts with no pay (pay comes from the template's default JD when it has one); submit is
  blocked until each JD has a wage per task. A hand-picked JD is still allowed but must include the template's skills.
- **Default:** generated JDs belong to their project and are hidden from the reusable JD list.
- **Recruitment:** the job post's criteria are generated from the JD (mandatory skills, experience, education and
  required demographics → REQUIRED; added skills and preferred demographics → PREFERRED). For the reviewer JD,
  requisitions (M10) get a "Fill from project JD" button that uses the reviewer JD for Expert and Reviewer-SME tiers.
- **(owner, 12 Nov 2026) Reviewers get their own public job post.** Built: one opportunity per project and role
  (`Opportunity.role`, unique per project and role). SME → Expert → PM projects have a second post, built from the
  reviewer JD (contribution role Reviewer; its criteria include the higher experience). The console's opportunity page
  has "Task authors" and "Expert reviewers" tabs (`?role=REVIEWER` on every owner route); the candidate app shows the
  post with a note that it is an Expert reviewer role.
- **Default:** reviewer applicants go through the same candidate flow (profile, identity, human selection decision).
  A SELECTED applicant with a verified identity becomes the project's Expert with "Make Expert"
  (`POST /projects/:id/reviewer-applicants/:enrollmentId/make-expert`): a Validator (REVIEWER) staff account assigned
  to the project. Creating that account, or adding the role to an existing account, stays an **Admin** action (as for
  `/users`; the temporary password is shown once and must be changed). A PM can assign an applicant who already has an
  active Validator account.
- **Default:** author flows (staffing, matching, campaigns, assignment journeys) use the author post only. Requisitions
  for the Expert and Reviewer-SME tiers send candidates to the reviewer post when the project has one.

### Console search bar (owner, 12 Nov 2026)

- **(owner)** Projects, Templates, Candidates and the other lists get a search bar on top of the table; a few letters
  must find a project or candidate, and search should be semantic. For Wave 3.
- **Built:** `GET /search/:type?q=` for projects, templates, candidates (the Applications list; the console has no
  separate candidate directory), requisitions, users and partners; `TableSearch` above each table. Typing filters the
  table to the matches and lists the best matches as links (keyboard: arrows, Enter, Escape).
- **Default: hybrid search.** By letters: title prefix, prefix of every query word, substring, then trigram similarity
  (pg_trgm), so 2–3 letters and typos work. By meaning: from **4 characters**, the query and each record's
  professional text are embedded with the same provider as near-duplicate detection (Vertex `text-embedding-005` in
  QA and production, the hashing stand-in locally and in tests) and ranked by cosine similarity (match ≥ 0.6). If the
  model fails, letters still work and the bar says so.
- **Default: access.** Each list's own rule applies (PMs: their projects; Validators: applicants in their assigned
  projects, never a declared conflict; Users: Admin only), so search never shows a record the list would not.
- **Default: privacy.** Names, emails and other personal details are matched by letters in the database only; only
  professional text (workflow, skills, specialties, jurisdictions, post titles, descriptions) goes to the embedding
  model. Search queries of 4+ characters are embedded too.
- **Default:** the index (`SearchDocument`) is derived data, refreshed from the source rows on each search (changed
  text is re-indexed; changed meaning is re-embedded, at most 20 records per search). It holds no business state, so
  index writes are not audited. Search ranks only; it never makes a decision.

## QA seed users: `qa-users` job (11 Nov 2026)

- **(chosen by Claude)** **Real journey, not database inserts.** Every write goes through the public API at `API_URL`
  (as `demo-setup` does): mock Google sign-in (subject `mock-<lowercased email>`, the same one the candidate app's
  mock screen produces), the mock identity simulation, enrollment, the accessible profile form (CF-30), explicit
  submit, the worker's suitability assessment, the Reviewer's decision and the C07 checklist. States, idempotency and
  audit events are therefore the real ones. The database is only read, to plan and to resume.
- **(chosen by Claude)** **Human decisions.** Each SELECTED decision is made by one of the seeded Reviewers, signed in
  with their own account, rotating across the ten; it is recorded as theirs (`enrollment.decided`, actor USER). The AI
  only recommends. If an assessment has not finished, the job stops short for that SME (no decision is synthesised)
  and a re-run continues.
- **(chosen by Claude)** **"Published template"** means what a PM can use: the newest PUBLISHED version of a workflow
  in an active domain. Drafts and retired templates are not covered.
- **(chosen by Claude)** **Pool per template.** Readiness is per project (FLOW2 section 9), so each template needs one
  pool: the oldest live project with a published opportunity (e.g. *KYC authoring demo*), else a new project
  `SYNTHETIC QA pool — <workflow>` created by `pm@praxis.demo` with template defaults, a USD 1 synthetic JD and a
  non-required country filter (GB, IN, US), then submitted and its opportunity published. A project the owner creates
  later needs its own applications (an SME can apply from the candidate app).
- **(chosen by Claude)** **Spread.** max(30, 3 × templates) slots, shared evenly over templates and filled with SMEs in
  turn, so each template has at least 3 different SMEs and each of the 30 SMEs at least one pool.
- **(chosen by Claude)** **Reviewers** are created by the demo Admin with `POST /users` (audited, no forced password
  change), and attached as Validators to every live project of the covered templates, so candidate and task review
  queues are staffed. An existing account with that email keeps its password; the REVIEWER role is added if missing.
- **(chosen by Claude)** **Synthetic data.** Names start `SYNTHETIC QA`; profile answers say they are synthetic; no
  evidence files; identity is the mock provider's test-mode session reference and status only. Onboarding
  preferences alternate GB (Europe/London) and IN (Asia/Kolkata), English C2, 20 h/week, email notifications off.
- **(chosen by Claude)** **Selection scope** comes from the published brief (domain, specialty, jurisdictions,
  contribution roles); blanks default to the template's domain, GB and IN, and Task author; language English; no expiry.
- **(chosen by Claude)** **Login rate limit.** QA allows 10 sign-ins a minute per route; the job waits out a 429 rather
  than failing, so a first run takes a few minutes.
- **(owner, 11 Nov 2026)** **Gemini option for the suitability assessment.** In QA every assessment failed: the
  evaluator was Claude Opus only and QA's Claude quota is 0. New setting `SUITABILITY_MODEL` (default `claude-opus-5`,
  unchanged); `gemini:<model>` uses Gemini on Vertex with the same prompt, the schema in the prompt (JSON mode) and the
  same validation. Still advisory: a Reviewer decides. *(chosen by Claude)* The `qa-users` job also runs pending or
  failed assessments itself with its environment's model (the worker's own `runAssessment`, so the same claim and
  SYSTEM audit), five at a time, at most 3 tries each; an assessment that still fails leaves the SME undecided.

## KYC template version 2: Golden Bank account opening (11 Nov 2026)

Owner: Anvil benchmarks Praxis with a golden KYC task (Golden Bank KYC authoring reference, golden-kyc-1.0.0); SMEs and
Reviewers must be able to author and accept tasks of that kind on the KYC template, so the whole cycle can be validated.
Owner chose a **new KYC template version** (not a separate template, not a change to the v1 form).

- **(owner)** KYC v1 keeps the KYC workbench; Wave 1 tasks are untouched. KYC v2 uses a new form,
  `kyc-account-opening`, built on the eight-section profile engine.
- **(chosen by Claude)** A template version chooses its form with `Template.profileId` (null = the workflow's default).
  The Admin picks it on a draft version ("Authoring form") and it is checked on save and publish (400 `UNKNOWN_PROFILE`).
  Projects keep the version they were created from, so a project's form never changes under it. The form is an
  *alternate* profile registered by ID only; the workflow's default lookup is unchanged.
- **(chosen by Claude)** What the form holds, from the reference:
  - S1: product (4 golden products), state (CA/NY/TX/FL/IL), application revision, assessment clock and calendar,
    execution limits, and the private scenario slot (1–10).
  - S2: evidence, parties with claimed roles (owner, teen/adult owner, parent, guardian, custodian, beneficiary,
    transferor, signer, attorney-in-fact) and the requested account terms.
  - S3: the fixed golden tool catalogue (21 tools, no free entries) with recorded responses, including 503/429 and
    pending observations.
  - S4: rules cited by key and exact published version.
  - S5: per-party assessment (CIP customer, identity status, open conditions), follow-up rounds (at most 3) and the
    specialist referral.
  - S6: the four-way recommendation.
  - S7: 5-point checks with the 2-point partial-credit anchor, critical failures and the scoring rule.
  - Private answers stay out of the agent view.
- **(chosen by Claude)** **Policy binding.** For a template version with a chosen form, every rule cited in S4 must be a
  rule version published for the project (key and exact version ID). Otherwise submission is blocked by
  `policy.bound-versions`. A project with no published rules is reported as a configuration gap, not a case fact.
- **(chosen by Claude)** One worked golden case ships as reference data (`GOLDEN_KYC_EXAMPLE`: teen joint checking, NY,
  slot 5, resolvable identity gap → `ready_for_approval`). `test/golden-kyc.test.ts` runs the whole cycle with it:
  template v2, project, published GB-01…GB-07, staffing, authoring, checks, Expert pass, PM approval, Approved Task
  Dataset.
- **(owner, 11 Nov 2026)** **Anvil export stays blocked** for golden-style tasks (`MISSING_BINDING` on the
  evaluator-graded checks). Authoring, review and the Approved Task Dataset continue. The golden checks need Anvil's
  task, environment and evaluator bindings and recorded run evidence. Praxis must **not** turn them into extra
  agent-output fields: that would change what is evaluated and could let the agent claim its own compliance. The Anvil
  team defines and documents how these bindings travel, including evaluator versions, evidence references and the
  handling of missing checks, and Praxis implements against that agreed contract. The Golden pack is an authoring
  reference, not an agreed Praxis-to-Anvil export format. Execution, evaluation and reporting stay in Anvil.
- **Open (owner):** the four other cell slots for the products (adult joint, individual, custodial) are authored by SMEs;
  only one worked case ships. The marketing multi-agent golden task will follow the same route when it arrives.

## Project export with Anvil validation (12 Nov 2026)

The owner asked for an Export button on the project page. PMs and Admins who may export validate one task at any time
and export once the project is complete. On export, Praxis calls Anvil's validate API, which says which tasks need to be
fixed. The owner has asked the Anvil team for that API.

- **(chosen by Claude)** **Who.** The project's owning PM or an Admin; anyone else gets 404, as for the project page.
- **(chosen by Claude)** **When.**
  - Validate needs at least one approved task (current records; a correction replaces the record it corrects).
  - Export needs that, plus one of: the distinct-task target is reached, the project is COMPLETED, or the end date has
    come.
  - Drafts and cancelled projects cannot export.
- **(chosen by Claude)** **Validate** takes exactly one task. **Export** validates every approved task and writes one
  file with one JSON line per task: the dataset record, its `praxis.anvil.export.v1` envelope (null when the task has
  no executable contract), and the verdict. The file is stored with its sha256 and can be downloaded again.
- **(chosen by Claude)** **Anvil's API is not published**, so its wire format is not invented. Praxis calls it through
  `AnvilTaskValidator`. Until the Anvil adapter is written against Anvil's documented contract, Praxis runs
  `PraxisPrecheckValidator`: the same checks as the per-record Anvil export. It is labelled "Anvil validation is not
  connected yet" in the console and recorded as `praxis-precheck` on every run.
- **(chosen by Claude)** **The verdict is advice only.**
  - It changes no task, review decision or dataset record. The PM decides what to do; the console links each flagged
    task.
  - If the validator does not answer, tasks are "not validated", never assumed valid.
  - Runs (`ProjectValidationRun`) are append-only and audited (`project.validated`, `project.exported`).
- **Open (Anvil):** the validate API contract: request (envelopes or records), response per task, evaluator versions,
  and error and timeout behaviour. Then the `anvil` adapter replaces the pre-check.

## Golden task packs: upload a form without a code change (12 Nov 2026)

Owner: "Marketing is taking time … I need an utility to upload it later, hopefully without any code changes." Guide:
`docs/authoring/GOLDEN-PACK.md`.

- **(chosen by Claude)** **Format.** A pack (`praxis.golden_pack.v1`) is the authoring form, which is already declarative
  data (`praxis.template_profile.v1`), plus up to 20 worked cases. It may also carry the template for a new workflow,
  because the console has no "new workflow" control.
- **(chosen by Claude)** **Checking.** A pack is checked before anything is stored (`POST /template-profiles/check`):
  - the form must register;
  - it uses sections storage and no specialised editor;
  - its ID must be unused;
  - every example must pass the form's checks.
- **(chosen by Claude)** **Storage.** `UploadedProfile` is append-only (database triggers); a form ID is never reused.
  Upload, and any template it creates, are audited. Admin only; PMs can list forms.
- **(chosen by Claude)** **New workflow.** A pack with `template` creates the workflow's template as a **draft** that
  already uses the form. The Admin reviews and publishes it: nothing goes live from an upload alone.
- **(chosen by Claude)** **Runtime.** Each API instance registers uploaded forms at start, after an upload and every
  minute. The server sends the chosen form with each task, so the SME app and the console need no rebuild.

## Praxis-Anvil contract: Praxis side built (12 Nov 2026)

The owner approved the final contract (`docs/anvil/PRAXIS-ANVIL-CONTRACT-FINAL.md`) and said to build. Praxis builds
what does not depend on Anvil's open questions.

- **(chosen by Claude)** **Anvil keys.** Anvil calls Praxis with an Admin-issued `ANVIL` API key (existing API-client
  mechanism: shown once, stored hashed, revocable).
  - New: keys can expire; `ANVIL` keys must (default 30 days, at most 90).
  - Expired or revoked keys get 401; other key kinds and staff sessions get 403.
- **(chosen by Claude)** **Template API** at `/api/v1/integrations/anvil/templates`: `contracts`, `validate`,
  `proposals`, `proposals/{id}`, `qualifications`.
  - Anvil's `{data, meta.request_id}` envelope.
  - `errors[]` holds what Anvil must fix; `praxis_requirements[]` holds staffing advice as counts only;
    `review_gates[]` is separate.
  - A reused Idempotency-Key with a different body gets **409**, as the contract says (Praxis's other routes keep 422).
- **(chosen by Claude)** **Proposal format.** The spec is `praxis.template_spec.v1-proposed`: a golden pack (authoring
  part) plus Anvil's requirement reference, execution part (environment, tool schemas, allowed evaluator kinds,
  output schema) and authoring/reviewing skills. The joint format is open question 1, so only this wrapper may
  change.
- **(chosen by Claude)** **Drafts from proposals.** A proposal creates a DRAFT template version:
  - version 1 for a new workflow (the pack must carry its template);
  - the next version of an existing workflow (409 when a draft is already open).

  The draft stores Anvil's part unchanged (`Template.anvilSpec`) and takes the authoring skills as the template skills
  (which drive the generated JDs). A Praxis Admin publishes; nothing goes live from the API.
- **(chosen by Claude)** **Qualification.** Anvil qualifies the exact template version hash: sha256 over RFC 8785
  JSON of workflow, version, form, execution part and skills (open question 2).
  - Receipts and revocations are append-only rows (`TemplateQualification`).
  - The console shows "Anvil-ready for benchmarks" only when the version is published and its latest receipt is
    QUALIFIED.
  - Variants copied from a template do not inherit its form or Anvil spec.
- **(chosen by Claude)** **Template gaps closed for Anvil-proposed templates.** Rubric criteria have an evaluator kind.
  On a template version with Anvil's spec, submission requires each criterion to use an allowed kind and each recorded
  tool call to use a tool Anvil described. Graph node types wait for Anvil's catalogue (question 3).
- **(chosen by Claude)** **Anvil export client.** Server-side only (`ANVIL_EXPORT_BASE_URL`, `ANVIL_EXPORT_TOKEN`;
  https only).
  - Raw ZIP, bearer token, no cookies or CSRF.
  - Business results are kept apart from auth, availability, transport, conflict and internal errors.
  - 1 MiB upload bound; a timeout.
  - The token is never logged or echoed.
- **(chosen by Claude)** **Gated validator.** When connected, project export checks `/contracts` first. Until Anvil
  advertises the generic Praxis export contract, no package is sent: tasks show Praxis's own issues plus "not
  validated by Anvil" with the exact reason. A task is never reported valid unless Anvil returned that.
- **Waiting on Anvil:**
  - the package format (Q1), canonical JSON (Q2), catalogue (Q3) and new codes (Q6);
  - then the package builder and the validate/resolve wiring.
- **Waiting on the owner:**
  - an Anvil export token and a Praxis `ANVIL` key, each in its secret store;
  - QA deploy approval.

## Anvil's eight answers: owner decisions (11 Nov 2026)

Anvil answered the eight contract questions (`Anvil-Praxis-eight-answers-v1.md`). Praxis feedback:
`docs/anvil/ANVIL-EIGHT-ANSWERS-PRAXIS-FEEDBACK.md`. The owner accepted these four recommendations:

- **(owner)** **Anvil key lifetime.** A Praxis `ANVIL` key never outlives the pilot bound
  (`ANVIL_CREDENTIAL_NOT_AFTER`, today 2026-12-11T05:48:04Z, the same bound as Anvil's testing window). It also stops
  working on every call once the Admin who issued it is no longer an active Admin. Within the bound the default stays
  30 days. No bound configured means no Anvil key can be issued.
- **(owner)** **Weights on Anvil-proposed templates.** Every criterion weight is above 0, has at most two decimals, and
  the weights total exactly 100 (checked in basis points). Other templates keep their rules.
- **(owner)** **5/2/0 descriptions on Anvil-proposed templates.** Every criterion states full credit (pass condition),
  partial credit and fail. The new optional `failCondition` field is required only there; current KYC forms are
  unchanged.
- **(owner)** **One Anvil project per environment** receives all Praxis exports. `ANVIL_EXPORT_BASE_URL` points at
  that project's generic path, `…/api/v1/projects/{project}/dataset-exports/generic`.
- **(chosen by Claude)** Revocation keeps authoring and flags affected projects, as Anvil answered (Q5) and the owner
  proposed. Anvil generic support is detected by the exact contract ID, never a similar name.

## Anvil's four confirmations: Praxis defaults (12 Nov 2026)

Owner: "Finish the remaining tasks. Will make one final build." Defaults taken, details in
`docs/anvil/ANVIL-FOUR-CONFIRMATIONS-PRAXIS.md`:

- `template_id` in the joint object is the template **lineage** UUID (stable across versions); the version row ID is
  returned as `template_version_id`. Both proposal formats stay accepted so earlier proposals keep working.
- A joint template's qualification hash is `template_sha256`; a qualification may name `(template_id, version)`.
- Readiness: a revocation event revokes only its receipt; an earlier-format REVOKED row still revokes all receipts.
- The export sends only the agent view of a workflow graph, and refuses any task whose Anvil public view would differ
  from Praxis's agent view (`GENERIC_PRIVATE_EXPOSURE`), rather than letting private sub-fields reach `actor.json`.
- Export resolves each Anvil-valid package with `Idempotency-Key: praxis-<package_sha256>`; validate never resolves.
- Package review provenance is `praxis-approved-record:<record id>:<content hash prefix>` (opaque, no person).
- `ANVIL_ENVIRONMENT` (default `qa` in the deploy script) binds revocation events with the project in
  `ANVIL_EXPORT_BASE_URL`; unbound environments refuse revocations.

## Keyless Praxis <-> Anvil (12 Nov 2026)

- **No API keys between Anvil and Praxis** (owner: "No need for API keys ... it's a waste of time"; Keystone K6; requirement 49172 section 7.1).
  - **Both directions:** each side sends a raw Google-signed ID token for its own runtime account. The "no auth at all" option was not taken.
  - **Inbound checks:** RS256; issuer exactly `https://accounts.google.com`; exact audience (this API's numeric run.app origin); pinned numeric subject and service-account e-mail; `iat`/`exp`.
  - **Grant:** the caller also needs an ANVIL grant row, checked on every request, plus the pilot stop (`ANVIL_CREDENTIAL_NOT_AFTER`).
    - The deploy's setup job creates the grant row. It is audited, and an Admin can revoke it.
    - A redeploy never re-creates or re-enables a revoked grant.
    - A grant row has no usable key.
  - **Scope:** a keyless caller reaches only the five Anvil integration routes; every other route answers 401.
  - **No legacy fallback:** once keyless is configured, ANVIL API keys are refused and new ones cannot be issued (409 `ANVIL_KEYLESS`). Other key kinds are unchanged.
  - **Outbound:** the runtime account's identity token for the Anvil origin, from the metadata server only. `ANVIL_EXPORT_TOKEN` is removed.
  - **Configuration:** Anvil's account and subject are repository variables, not secrets, kept out of this public repository.

## Corrected KYC template: reusable five-state proposal (13 Nov 2026)

- **Owner:** "Finish the corrected KYC and Marketing templates." Contract: Keystone K1–K6; requirement 49172, sections 5.1–5.3 and 7.2.
- **Execution part:** Praxis accepts `anvil.template-execution.v2` as well as v1 and stores it unchanged.
  - v2 needs `federalPolicies` as `{id, version, content_sha256, publication_ref}`.
  - Bank rules stay in `rules`.
  - The contracts endpoint lists `execution_schema_versions`.
- **Case selector:** the template block may carry `caseSelector {field, source, values}`.
  - The source must be a required pick list whose options equal the values exactly.
  - The target is one task per value, so a declared `defaultDistinctTarget` must equal the number of values.
  - No coverage or edge-case quota is allowed. Cases are dataset inputs; the dataset is bound at export only.
- **Outputs:** a reusable form sets `contract.outputsFrom: "template_execution"`.
  - Its answer schema is the template's `execution.output_schema`.
  - It declares no per-task output field or expected answer, because expected answers are private dataset material.
  - A case-selector form must set it.
- **A proposal for an existing workflow** creates the next DRAFT version.
  - The cardinality its template block states (target, coverage, edge cases) replaces what was copied from the latest version.
  - The corrected KYC therefore does not inherit v4/v5's target of 200 and their quotas.
  - Published versions are untouched.
- **Form IDs are never reused.** v4 and v5 keep `golden-kyc-openenv-v2`; the corrected form needs a new ID.

## Marketing Task2 (12 Nov 2026)

Review of the Golden Task2 Marketing handoff v1.1; details in `docs/authoring/MARKETING-TASK2.md`.

- **(owner)** **Rubric scale.** Keep the author's approved 0-4 scale with groups A-G and the B minimum. Praxis adds a
  `zero_to_four` criterion scale with groups beside 5/2/0, and asks Anvil to accept it as an exception to its Q4 answer.
- **(owner)** **Real source data.** FineQuestions and ESCI rows stay in Anvil's fixture archive; Praxis stores only
  dataset, record range, checksum and licence.
- **(owner)** **Route.** DM03 template version 2 with the alternate form `marketing-campaign-task2`, a worked US case
  and an end-to-end test, as for KYC v2.
- **(owner)** **Graph additions.** An `external_system` step (Task3), a `simulated` flag on person steps, and an
  evidence release schedule in the form; the controller's weekly release is the loop back to intake.
- **(chosen by Claude)** A template version's agent mode follows the form it chooses (set when the form is set,
  audited). Without this no template version could be multi-agent.
- **(chosen by Claude)** A form may own its starting workflow (`templateStartingGraph(workflow, version, profileId)`).
- **(chosen by Claude)** The two "several incoming routes" graph warnings on the Task2 workflow stay: both steps are
  reached by exclusive routes. Refining the checker is later work.

## Marketing Task2 as ONE reusable VEYRA Hush One task (13 Nov 2026)

- **Owner and requirement:** "Marketing: the VEYRA Hush One headphone launch template has the five-agent graph and 0–4 rubric, not the old single-agent Phone template." Requirement 49172 section 6; Keystone's four wire decisions.
- **New workflow, "VEYRA Hush One headphone launch"**, with form `veyra-hush-one-launch-v1`.
  - The old "Launch of Noise Cancelling Phone" lineage is left as it is.
  - The form is **not built in.** It reaches Praxis as data in Anvil's template proposal (section 7.2), so an Anvil proposal creates the DRAFT and an Admin publishes it.
- **One reusable task, target 1:**
  - **Removed per-case fields:** case outcome, role and weekly expectations, expected budget handling, findings, rationale, known gaps, evidence release schedule and recorded tool responses. Campaign cases are Anvil dataset inputs.
  - **Outputs:** `contract.outputsFrom: "template_execution"`, plus a required output contract.
  - **Markets:** the five locales are listed as in scope; only qualified ones run (US first).
  - **Budget:** the USD 200,000 is one shared simulated authority, never multiplied per locale.
- **Wire IDs:**
  - The critical failures are `CR-01`…`CR-06`, labelled CR01…CR06 for people.
  - The graph keeps `praxis.workflow_graph.v1-proposed` and the role IDs `orchestrator`, `intent`, `performance`, `brief` and `policy`; Anvil's adapter maps them to its own names.
- **Execution part `anvil.template-execution.v3`** is accepted only with the exact public rubric descriptor:
  - `{scale: zero_to_four, formula: "criterion weight * level / 4", groups A10 B20 C15 D10 E15 F15 G15, minimum {total 80, adaptation 12}, critical_rule_ids CR-01…CR-06}`;
  - a 0–4 template is never checked against the 5/2/0 anchors.
- **Agent mode:** a proposed version's agent mode follows its form.
- **Open-slot tags:** an open slot is asked for coverage tags or an edge case, and a reviewer to confirm them, only when the template has coverage dimensions or edge cases.
- **Invalid proposals:** refused with 422 and audited as `template_proposal.refused`; a repeat with the same Idempotency-Key replays the refusal. Before this fix they returned 500, because the audit guard treated the stored 422 as an unaudited change.

## SME profile chat on Gemini in QA (13 Nov 2026)

- **(owner)** QA has no Claude quota on Vertex, so every SME profile chat answer failed with "I couldn't process that answer just now". The owner chose option 1: let the profile chat run on Gemini, as the suitability assessment already does.
- **Setting:** `PROFILE_MODEL` takes `gemini:<model>`, `claude:<model>` or a Claude id.
  - Empty, it follows a Gemini `AUTHORING_MODEL` (as QA has), otherwise Claude Opus 5 as before.
  - `infra/demo/deploy-demo.sh` sets `gemini:gemini-3.8-flash` explicitly for QA.
- **Same contract for both providers:** the same rules, escaped answer and output schema; output is validated and narrowed to the fields the controller asked for. Any failure is "assistant unavailable", so the candidate keeps "retry or use the form". The model only proposes facts; the candidate confirms each one.

## Anvil-defined templates in the Meta-Compiler: "Defined by Anvil", not "n/6 Valid" (13 Nov 2026)

- **Problem (owner, QA):** KYC v5/v6 and VEYRA Hush One showed "1/6 Valid" with red "to fix" pills (Domain 5, Data 5,
  MCP 1, Guardrails 2, Rubric 1). These are not errors. Those versions have no Harbor blueprint; `blueprintOf()`
  pre-fills only panel 0, so `sectionProblems()` flags every empty stage 1–5 item.
- **Decision (task from the owner's session; chosen by Claude where marked):**
  - A template version with `anvilSpec` set is **defined by Anvil**: its execution, tools, rubric and environment come
    from Anvil's execution part, not from the Harbor blueprint. Publishing and projects already work without it.
  - The template page's stage navigator shows **"Defined by Anvil"** with the execution schema version, a one-line
    rubric summary and the starting graph's role ids, instead of "n/6 Valid" and the per-stage "to fix" pills. The
    stage problems list and the "n/6 valid: fix every stage" Generate hint are hidden; Generate stays disabled (it is
    for Meta-Compiler blueprints).
  - The directory (Admin) shows "Defined by Anvil" on such a row instead of "n/6 valid".
  - **(chosen by Claude)** Data path: `GET /templates/:id/anvil` gains `definition` (`AnvilDefinitionDto`, read-only
    summary from `anvilDefinition()` in `@praxis/shared`); `DirectoryRowDto` gains `definedByAnvil`. Rubric summary:
    a v3 0–4 descriptor reads "0–4 scale, 7 groups, minimum 80; N criteria mapped to evaluators"; otherwise
    "5/2/0 per criterion; N criteria mapped to evaluators".
  - The Meta-Compiler validator (`sectionProblems`, `validSections`, S2-07 / S2-17) is **unchanged** for
    Harbor/Meta-Compiler templates, and the API still returns `problems`/`validSections` for every template.
  - Anvil-owned parts are only read, never edited.

## One slot and one task per case-selector value (13 Nov 2026)

- **(owner)** "Start the fix for one task per state." The first project on KYC v6 got five generic open slots, so two authors could pick the same state and another state would get none.
- **Stored on the template:** a version keeps its `caseSelector` (`{field, source, values}`) in its own column.
  - A proposal or golden pack sets it from its template block; a block without one clears it.
  - A new version made in the UI keeps it (same form). A variant (a new workflow) does not.
  - The migration backfills existing versions from the stored Anvil proposal (`anvil_spec.authoring.template.caseSelector`), which changes nothing else.
- **Slots:** a project on such a version gets exactly one required, non-open slot per value, in the selector's order, whatever the project's target.
  - Each slot carries its value (`coverageTags.case`), and the issued task's `input.slot.case` carries it to the author.
  - Its brief names the value with the form's labels when the form is registered, for example "Governing state: California (CA)".
- **Authoring:** the candidate editor pre-fills the form's selector field (for example `S1.governingState`) from the slot when it is empty.
  - Submission check `case.selector` (section S1) blocks a task whose field differs from its slot's value, or is empty.
  - The slot's value is accepted as a coverage value although it is not a coverage dimension.
- **Projects created before this change:** job `case-selector-slots <projectId> [--apply]` replaces their generic slots with one per value.
  - It is a dry run by default.
  - It refuses once the project has any task, or any slot that is offered or assigned, so no expert's work is touched.
  - It is audited as `project.slots_rebuilt` (actor SYSTEM).

## QA smoke job: `qa-smoke` (14 Nov 2026)

- **(owner)** After several QA P0s that unit tests missed (FK grant on an append-only table, LlamaExtract project ID,
  tokenised quotes, failed jobs holding budget), build an end-to-end smoke test that walks the real journey over the
  public API against real QA infrastructure, run it now and after every QA deploy, and report PASS or FAIL per step.
- **(chosen by Claude)** **Public API only, as named actors.** Unlike `qa-users`, the job never reads the database; every
  id it needs comes from the routes the apps use. The seeded Reviewer `reviewer01@praxis.test` makes every human
  decision (selection, task acceptance); AI output only informs. No route was added; a step that cannot be done through
  existing routes fails and names the gap.
- **(chosen by Claude)** **Steps and dependencies:** `health`, `sign-in`, `project`, `policy`, `staffing`,
  `authoring`, `review`, `export`, `cleanup`. Policy and staffing both need only the project, so one failing still lets
  the other run; authoring needs both. Cleanup runs whenever a project was made. Exit code 0 only when no step failed;
  SKIPPED does not fail the run.
- **(chosen by Claude)** **A fresh SME per run** (`smoke-<UTC timestamp>@praxis.test`). Accepted assignments on
  cancelled projects still count against an SME's concurrent-project limit (2), so one fixed SME would be refused from
  the third run on. Open question for the owner: should cancelling a project close its accepted assignments?
- **(chosen by Claude)** **Policy review:** the PM reviews every extracted rule that has no open problems and excludes
  the others with a recorded reason, because publication needs every draft decided. "Most citations resolved" means at
  least 50% RESOLVED.
- **(chosen by Claude)** **The case the SME saves:** the Golden KYC worked case on the account-opening form; an uploaded
  form's first worked example (Admin route `GET /template-profiles/:id`); otherwise the form's deterministic synthetic
  sample. It cites the rule this run published (key and exact version) and sets the slot's case-selector value.
- **(chosen by Claude)** **Project settings:** chatbot and classic editor (`BOTH`), route SME → PM with the Reviewer
  deciding, one distinct task and one per expert, so a full pass ends with the project COMPLETED (a completed project
  cannot be cancelled; cleanup leaves it). Failed runs cancel their project, pausing it first when in progress.
- **(chosen by Claude)** **Export:** only Praxis's own pre-check. When the deployed export validator is Anvil-gated,
  the step is SKIPPED with that reason, because validating would call Anvil.
- **(chosen by Claude)** **Cost report:** the extraction's cost as the API reports it, and estimates for the calls it
  does not price: suitability $0.01, authoring assistant $0.005, embedding $0.0001. One run is about $0.11.
- **Gap found while building it (in-process run against the real routes):** on KYC v6's per-state form
  `golden-kyc-reusable-v1` the job reaches submit, but the form has no worked example, so the generic sample fails
  `anvil.evaluator-binding` and `profile.S3.environment`. The report says so. Pinning the older account-opening version
  is not possible, because PMs are offered only the newest version of each workflow.
- **(DevOps session for the owner, 14 Nov 2026, after QA run `praxis-qa-smoke-86qrn`)** "Fix the authoring step to
  produce a VALID KYC v6 task … build the synthetic answer from the template itself … don't relax the submit checks."
  - **(chosen by Claude)** No route shows authors the template's evaluator mapping, so the job reads it from the
    workbench pre-check (`POST /me/tasks/:id/check`), as a human author does: `anvil.evaluator-binding` names the
    criterion IDs, then `anvil.evaluator-kinds` names each evaluator and version. No new route and no check relaxed.
  - **(chosen by Claude)** Every pick list takes a value the form allows (the generic sample's S3 environment `none`
    is not on the v6 form). Weights are split evenly to exactly 100; the first criterion is critical; criterion text
    is synthetic.
- **Deploy:** `praxis-qa-smoke` Cloud Run job, deployed but never run by `deploy-demo.sh` (same secrets as
  `praxis-qa-users`, no retries, 1 hour timeout). Runbook: `docs/ops/QA-ENV-SETUP.md` section 7.

## Policy rules page: live extraction progress, rules table and "Apply to project" (14 Nov 2026)

Owner defects "Issue 1" and "Issue 2" on the project Policy rules page. Requirements are in `docs/prd/PRD-POLICY-RULES.md` section 5.6.

- **(owner)** "Since the Project is authored by admin or PM its automatically means reviewed. No need for extra approval." and "No further review required. This screen is done by Admin or PM."
  - Ticking **Apply to project** (PM or Admin) *is* the human review: the rule's current version becomes Reviewed, with the actor recorded and an audit entry (`policy.rule_applied`). There is no separate approval step.
  - The box is ticked exactly when the current version is Reviewed, so no new column is needed.
  - Unticking a Reviewed rule never changes the Reviewed version (it is immutable). A new draft version with the same content is made instead (`policy.rule_unapplied`), and the rule drops out at the next publication.
  - Ticking an Excluded rule makes a new version and applies that one.
- **(owner)** "Read the policy and define the rules that can accepted by the Anvil." The AI drafts each rule's fields (requirement, type, applicability, conditions, exceptions, effective scope, evidence) from the policy text: **Define with AI**. The draft is saved as an ordinary edit (`policy.rule_ai_defined`, model recorded), and the PM can change it before ticking.
- **(owner, guardrail)** The AI only suggests. It never ticks, reviews, excludes or publishes. Prompt suggestions are shown as "Suggested" with a one-line reason, and the PM still ticks each rule.
- **(chosen by Claude)** Rules that are not ticked no longer block publication. The preview lists them as "Not applied", and the published set records them in `excluded` with the reason "Not applied to this project". This is not a silent omission: it follows from the owner's rule that ticking is the review. AC06 still holds, because Draft and Needs-definition versions are never included. Conflicts block only when they involve a ticked rule.
- **(chosen by Claude; the owner did not answer the question)** Evidence quote not found word-for-word in the source: ticking shows a warning, and the PM confirms "I checked the source" (`acceptUnverifiedEvidence`). The audit entry and the published set's content keep the citation's `resolution`. Without a verified locator, the Anvil project-policy manifest points to the whole document version. Without the confirmation the API returns 422 `EVIDENCE_UNVERIFIED`.
- **(chosen by Claude)** Definition gaps (type unknown, no scope, no effective scope): the page runs Define with AI before applying a rule that has gaps. A rule with no requirement text cannot be applied. Any gaps left are recorded in the audit entry as warnings.
- **(chosen by Claude)** Model: `POLICY_AI_MODEL` (`gemini:<model>`, `claude:<model>` or a Claude id). Empty follows a Gemini `AUTHORING_MODEL` (QA, which has no Claude quota), otherwise `claude-sonnet-5-5`. Without `VERTEX_PROJECT_ID` a deterministic mock is used. The cap is `POLICY_AI_DAILY_CALL_CAP` calls per client per day (default 1000), counted from audit entries. Tests use the mock and test doubles, never live calls.
- **(chosen by Claude)** Prompt suggestions are not stored as rule state. Each run is audited (`policy.rule_suggestions_requested`, with the prompt, the document and the suggested rule keys).
- **(chosen by Claude)** Extraction progress: the page polls `GET /policy/extraction` every 3 s while any job is not terminal. It stops when all jobs are terminal and then reloads the rules. It gives up after 35 minutes, since the worker's deadline is 30.
- **(chosen by Claude)** **Apply all suggested** is a button the PM clicks after reading the suggestions. It ticks each suggested rule as that PM, one audited command per rule, and skips any rule whose evidence needs a confirmation. The AI itself still ticks nothing.
- **(owner, via the DevOps session)** A ticked rule that is still incomplete (type unknown, no scope, no effective scope) is applied with a warning but **blocks publication** until it is defined, because Anvil cannot accept it. Unverified quotes warn and need confirmation but do not block. This replaces PRD AC06's separate review step: the tick is the review.

## MVP1 design approved (15 Nov 2026)

- **(owner)** "Ok approved." This covers the MVP1 design in `docs/design/PROJECT-SCREEN-DESIGN.md` and the review page
  (claude.ai artifact "Praxis MVP1 Design", version 7).
- Development follows the no-breakages rule and the build order, starting with step 1: the PM or Admin assigns a
  person to a specific task.
- Before development, the owner tells Anvil (Keystone) to pause integration testing. The message is in the shared
  outputs folder.

## MVP1 build: one PR, built in one run (15 Nov 2026)

- **(owner)** "One PR for everything." Steps 1 to 9 of the MVP1 build order are built on `feat/mvp1-forge` in one continuous run, committed step by step with tests, and opened as one PR.
- Push, merge and deploy each still need the owner's yes. QA runs need the owner's yes in the DevOps session.
## QA fresh start: SME cleanup and matched SME seed (14 Nov 2026)

- **(owner)** "Delete all SME ... First Delete All the users and Purge all the data. Second get 10-15 Profiles which matches the requirement. Then I should be able to directly assign to the Project. and Start authoring the task." Later in the same message: "Also Remove already uploaded documents and Policies. I will start fresh."
- **(owner)** The candidate UI and journey will be rewritten from a spec the owner will give later. Nothing in the candidate app changes here.
- **(chosen by Claude)** "All the users" means SMEs. Console users (Admin, PM, the 10 seeded Reviewers), templates and the audit log are kept.
- **(non-negotiable)** Append-only and immutable rows are never deleted or changed, and triggers are never disabled. An SME with such history is **retired**, not deleted:
  - history that triggers retirement: selection decisions, approved task records, SME-authored tasks, earnings, standings, policy proposals, payouts, certifications, or tasks issued to them;
  - retirement deletes their sign-in identities and sessions, so they cannot sign in and the same email later starts a brand-new account;
  - it deletes their matches, withdraws open applications, cancels proposed or accepted work with no task issued, marks the candidate deleted, and closes and anonymises the account.
  - Matching already skips deleted and closed candidates. Every other SME is hard-deleted with all their rows. Job: `qa-sme-cleanup`.
- **(non-negotiable)** Policy documents, their versions, rules, citations and published rule sets are immutable. "Remove documents and policies" is done by cancelling the projects that hold them with the existing `qa-project-cleanup` job; the owner then creates new projects and uploads policies there.
- **(chosen by Claude)** 12 matched synthetic personas (`apps/api/src/jobs/qa-personas.ts`):
  - 8 KYC personas spread over CA, NY, TX, FL and IL;
  - 4 Marketing personas.
- **(chosen by Claude)** The personas are seeded with `qa-users --matched --project <id>`:
  - only into the projects named, each persona matched to the project's template by track;
  - through the real journey, so a named seeded Reviewer still makes every selection;
  - a template that is neither KYC nor Marketing is refused.
- **(chosen by Claude)** "Directly assign" keeps the PM's Assign click as the decision. `qa-users --accept` then makes the seeded personas accept their proposals through the candidate endpoint, so the PM can sign in as one and author straight away. It never signs up a persona that was not seeded.
- **Run order in QA** (each step needs the owner's direct yes in the DevOps session; dry runs first):
  1. `qa-project-cleanup`, then `--apply`;
  2. `qa-sme-cleanup`, then `--apply` with `QA_SME_CLEANUP_CONFIRM=delete-all-smes`;
  3. the owner creates the new KYC and Marketing projects, uploads policies and publishes each opportunity;
  4. `qa-users --matched --project <kyc> --project <marketing>`;
  5. the owner assigns on the staffing page;
  6. `qa-users --accept`.

## QA reset before the new flow (15 Nov 2026)

- **(owner)** "Delete all the users. We will create it in new flow. Delete all the projects. Only two templates from Anvil. Rest of the templates you can delete it. In Admin keep all the users and password." Also: "If we cannot delete it please archive it."
- **(chosen by Claude)** "Users" means candidate-app people (SMEs and Reviewers). Console users are kept.
- **(non-negotiable)** Rows with locked history are archived, not deleted:
  - projects are cancelled;
  - SMEs are retired (closed, anonymised);
  - templates are retired.
- **(chosen by Claude)** The two templates are named by id (`--keep`). Other versions of the same lineage are left untouched, so published history (KYC v4, v5) stays immutable.
- **Job:** `qa-template-cleanup`.
- **Run order:** projects, then SMEs, then templates. A dry run comes first each time, and each run needs the owner's yes in the DevOps session.
- **(owner, 15 Nov 2026) Standing approvals for the MVP1 build:**
  - push `feat/mvp1-forge` and open the single MVP1 PR;
  - merge it into main once every CI check passes;
  - fold in `feat/qa-sme-reset` (QA reset jobs) and `fix/policy-suggest-timeout`;
  - message the DevOps session to prepare the QA deploy;
  - "gcp deployment".
  - The DevOps session's own rule still asks for the owner's yes in that session for each deploy and QA data run.

## MVP1 step 1: direct assignment (15 Nov 2026)

- **Settings** live in `Client.settings.forge` (`newFlow` default off, `candidateSignIn` default `OFFLINE`), read by
  Admins and PMs at `GET /admin/forge-settings`, changed by Admins only (`PUT`, audited `forge.settings_updated`).
- **(chosen by Claude)** Offline sign-in is refused when `APP_ENV=production` (and for a production build that claims
  `APP_ENV=local`), as the design says. Staging and demo (QA) allow it.
- **(chosen by Claude)** Sourcing works whatever the switch says (it is additive). Direct assignment and change of
  author need the new flow (`409 NEW_FLOW_OFF`).
- **(chosen by Claude)** "New or active projects" for Sourcing: Ready for staffing, Staffing, Staffed, In progress and
  Paused. Draft, Completed and Cancelled are refused (`PROJECT_NOT_OPEN`).
- **(chosen by Claude)** A person is never both SME and Reviewer on one project: the same email assigned in the other
  role is refused (`BOTH_ROLES`) and hidden from the Assign screen.
- **(chosen by Claude)** Task rows (one per coverage slot, CREATED) are made on submit with the new flow on, and lazily
  (audited `project.task_rows_created`) by the project's People and Assign reads and the assign route. The task's
  `input.slot` is built by the same function as `allocateTasks`.
- **(chosen by Claude)** Account for a directly assigned person: an SmeUser already signed in with `mock-<email>`, or
  with that contact email, is reused; otherwise one is created with no sign-in identity (claimed at first sign-in in a
  later step). The SME gets a minimal Candidate (`poolStatus ASSIGNED_DIRECT`) and a ProjectAssignment with no
  proposal; a Reviewer gets no Candidate.
- **(chosen by Claude)** No per-expert cap is applied when the project's `maxPerExpert` is empty. SME places count the
  SMEs currently assigned against `requiredWorkers`; a person who already holds a place can take more tasks.
- **(chosen by Claude)** The first direct author assignment moves a Ready for staffing, Staffing or Staffed project to
  In progress (audited `project.started`, `direct: true`), so Pause and Resume work as today.
- **(chosen by Claude)** Changing the author (only while Assigned and not started): when the old author holds no other
  task on the project, their Sourcing entry and project place are released (audited).
- **(chosen by Claude)** Candidate gate: the new-flow rules apply when the setting is on **and** the SME is assigned by a
  PM or Admin on that project. Then identity, proposal-acceptance, selection and onboarding checks are skipped, pulling
  returns `409 PM_ASSIGNS_TASKS`, `canPull` is false and the studio's first open never allocates. An SME from the
  earlier journey keeps the earlier rules (and can still pull) while the setting is on, so the old journey keeps
  working until the owner retires it.

## MVP1 step 2: task review (15 Nov 2026)

- **Routes.** `GET /projects/:id/forge-tasks` and `GET /projects/:id/forge-tasks/:taskId` (Tasks tab and task page) and
  `POST /projects/:id/tasks/:taskId/decision` (decision box), for Admins and the owning PM. `GET /me/reviews`,
  `GET /me/reviews/:taskId` and `POST /me/reviews/:taskId/decision` for the external Reviewer (candidate app). All need
  the new flow (`409 NEW_FLOW_OFF`); the earlier `/review/...` routes are unchanged.
- **(chosen by Claude)** One engine: the Reviews screen, the Tasks tab and the external Reviewer share the same
  decision code (`decideOneStep` for Author → PM/Admin, `decideStageFor` for Author → Reviewer → PM/Admin), with the
  decider given as a console user or an external Reviewer. Audits keep their action names and add `via: tasks_tab`
  (Tasks tab) or `reviewer: external, smeUserId` (Reviewer).
- **(chosen by Claude)** Checklist: the review checklist keys are generic (realistic, correct, covers the slot, fair
  difficulty, distinct, rubric catches failures), so approving on the Author → PM/Admin route needs all of them true
  (`400 CHECKLIST_INCOMPLETE`), as the Reviews screen does. PM approval on the Reviewer route needs no checklist (as
  today's stage decision), and the external Reviewer's checklist is optional and stored as sent (the design shows only
  per-section comments).
- **(chosen by Claude)** The person who wrote a task (email match) or declared a conflict with its author never decides
  on it from the Tasks tab, Admins included (as the Reviewer route already does). Their row shows "Waiting for PM".
- **(chosen by Claude)** The Tasks-tab decision is bound to the submitted version and its content hash on both routes
  (`expectedVersion`, `expectedRevision`; stale → `409 STALE_STAGE_DECISION` / `STALE_REVISION`); SME → PM decisions made
  here also store the content hash.
- **(chosen by Claude)** The external Reviewer's request also takes `duplicateDecision` and `confirmedCoverage`
  (optional): needed only for a task flagged as a likely duplicate or on an open coverage slot, as the Expert stage
  requires today. Without them such a task could not be passed.
- **(chosen by Claude)** TaskReview has no reviewer kind column: an external Reviewer's decisions carry their SmeUser id
  in `reviewerId`; names are looked up in users, then candidate accounts. The task's console `reviewerId` is set only by
  console users.
- **(chosen by Claude)** Reviewer Home statuses come from the Reviewer's own latest decision: To review (submitted and
  waiting for them), Sent back (they returned it), Approved (they passed it, whatever happened next). Tasks not yet
  submitted and never decided by them are not listed. The Review page shows the latest submitted version, its checks
  and flags (as a Validator sees them), never other authors' content (no similar-task texts).
- **(chosen by Claude)** Task page output: none while Open, the draft read-only while Assigned or In progress, else the
  latest submitted version. "Date" is the latest of created, assigned, started, submitted and decision times.

## MVP1 step 3: candidate app (15 Nov 2026)

- **Routes.** `GET /public/forge-settings` (public: `newFlow`, `candidateSignIn`, for the client sign-in uses),
  `GET`/`POST /me/forge/terms` (Before you start) and `GET /me/forge/home` (Home). Terms routes need the new flow
  (`409 NEW_FLOW_OFF`); Home answers `newFlow: false` with empty lists when it is off.
- **(chosen by Claude)** Account claim. The design makes the email a PM or Admin uploaded in Sourcing the candidate's
  sign-in, so with the new flow on, a first sign-in whose Google email is verified and matches a sourced SME or
  Reviewer in the client links the new sign-in identity to the account made for that person (pre-created in step 1,
  no sign-in identity yet), setting the 18+ time if missing. If no account was made yet, a new one is created and
  every sourced row with that email points at it. An account that already has a sign-in identity is never taken over
  (a second Google account with the same email gets a new, empty account), nor is one when the person's rows point
  at more than one account. Unverified emails never claim. With the new flow off, sign-in never merges by email, as
  before. Audited `candidate.account_claimed` with ids only.
- **(chosen by Claude)** Terms. Acceptance is recorded as Consent rows: `terms:<key>` with the document's sha256 as
  the version (one per current terms document) and `synthetic_data_only` version `1`. Accepting needs the hashes of
  the current versions (`409 TERMS_CHANGED`), is refused for placeholder terms where onboarding refuses them (live
  identity required, or a production build other than demo: `409 TERMS_PLACEHOLDER`) and is idempotent (no second
  set of rows; each call is audited `candidate.terms_accepted`, the repeat with `alreadyAccepted: true`). A newer
  published version must be accepted again.
- **(chosen by Claude)** Directly assigned work (step 1's gate) also needs accepted terms: the gate answers step
  `terms` (`href: /welcome`). The external Reviewer's task page and decision answer `409 TERMS_REQUIRED` until
  accepted; the Reviewer list on Home is not gated.
- **(chosen by Claude)** Home: author tasks are the tasks assigned to the person in projects where they are a directly
  assigned SME (status as `smeTaskStatus`; `reworkComments` counts the latest send-back's comments while in Rework).
  Review tasks are step 2's Reviewer list. Sorted on screen rework first; the next step is rework, then To review,
  then In progress, then New. No tasks at all shows "No tasks for this account yet" with the signed-in email.
- **(chosen by Claude)** Candidate app with the new flow on: the header shows only Home and Sign out (signed out:
  Sign in); sign-in skips the identity step and goes to Before you start until the terms are accepted, then Home; the
  task page returns to Home. A failing settings or session read is treated as the earlier journey and signed out, so
  pages never fail on it. The Online sign-in screen is a later step.
- **(chosen by Claude)** Review comments: the Review page has one comment box per design group of the form's eight
  sections (S1, S2, S3-S4, S5, S6-S8, hyphen as stored). The task page places a comment under every section its key
  covers (a range covers each section in it; an en dash is accepted), highlights those sections, opens on the first
  one, and lists comments naming no section of the form (for example W04 from the console) at the top. The KYC v1
  workbench is unchanged.
- **(chosen by Claude)** The Reviewer's Approve on a task flagged as a likely duplicate needs a tick that it is
  distinct (sent as `ACCEPT_AS_DISTINCT`; send-back sends `REWORK`), and on an open coverage slot a tick confirming
  the task's own coverage tags and edge case, because step 2's API requires them.
## MVP1 step 4: export (15 Nov 2026)

- **(chosen by Claude)** With `newFlow` on for the project's client, a project's tasks are its coverage slots. A slot
  counts as approved when it has a current (not superseded) ApprovedTaskRecord or an ACCEPTED task; a REJECTED task
  does not count. Export opens only when every slot is approved and there is at least one slot; "marked complete", the
  end date and the distinct target no longer open it. Validate still needs one approved task, at any time. Reason text:
  "Export opens when all 5 tasks are approved (1 of 5 now)." ("the task is" for one). With `newFlow` off nothing
  changes. The rule is the pure `exportEligibility` with an optional `allTasks: {totalTasks, approvedTasks}` input.
- **(chosen by Claude)** KYC v7 export: a task whose template has a case selector other than `governing_state` gets
  `case_selector: {field, value}` in its manifest entry. The value is the slot's case value (`input.slot.case.value`),
  or the authored value at `caseSelector.source` when the slot has none. A differing authored value is a package
  problem (`GENERIC_CASE_SELECTOR_MISMATCH`), and no value at all is `GENERIC_CASE_SELECTOR_MISSING`; the task is not
  sent. `coverage: {example_governing_state}` is added when `S1.exampleGoverningState` is a non-empty string, and left
  out otherwise. The new keys change v7 package hashes only.
- **(chosen by Claude)** v6 (state-selector) packages stay byte-identical, behind
  `CASE_SELECTOR_IN_STATE_PACKAGES = false` in `apps/api/src/anvil/generic-package.ts`, until Anvil confirms whether
  v6 should carry `{field: 'governing_state'}` too. A test pins a v6 fixture's package and ZIP hashes to the values the
  code produced before this change. The schema, file names, API paths and identifiers are unchanged.
- **(chosen by Claude)** Export panel: the button is "Export to RL Gym" and validation is "Validate"; the panel shows
  the API's reason while export is closed. The contract §6 text on the Praxis side ("marked complete, or end date")
  describes the old flow only; it was not edited in this step.
## MVP1 step 7: Tutorial and Help (15 Nov 2026)

- **(chosen by Claude)** Tutorial. New nullable `Template.tutorialVideoUrl` and `tutorialChapters` (`[{title, at}]`,
  seconds), migration `20261130000000_template_tutorial` (additive). `PUT /templates/:id/tutorial` (Admin) takes an
  https address of at most 500 characters, or `null` to clear, and up to 20 chapters (title 1-100 characters, `at` 0 or
  more), stored sorted by time; clearing also clears the chapters. It is display metadata, so it creates no template
  version and is set on every version of the workflow (projects keep the version they use, and each sees the same
  video); a new version copies it, a variant (a new workflow) starts without one. Audited `template.tutorial_set` once,
  on the version named, with before/after and the number of versions changed. Template DTOs carry `tutorial`;
  `GET /me/tasks/:id` and `GET /me/reviews/:taskId` carry `tutorial: {videoUrl, chapters} | null`.
- **(chosen by Claude)** Console: the template page has a "Tutorial video" card (address, chapter rows with title and
  mm:ss, Save) for Admins and the current value read-only for PMs. Candidate app: "Tutorial" opens a card with an
  HTML5 video when the address ends in .mp4, .webm or .mov (query and fragment ignored), chapters seek it; any other
  address is a link "Open the tutorial video" (new tab, noopener). The reviewer page also has the Tutorial button, as
  this step's brief asks (the design calls Tutorial "for authors").
- **(chosen by Claude)** Help. `POST /me/tasks/:id/help` (the author's own task, the same access as `GET
  /me/tasks/:id`) and `POST /me/reviews/:taskId/help` (the assigned Reviewer, the same access as `GET
  /me/reviews/:taskId`: new flow on, terms accepted, not their own task) take `{question 1-1000, history ≤ 10}` and
  answer `{answer, scoped: true}`. Help works for any task the caller may open: the author's route with the new flow on
  or off, the Reviewer's only with it on (as the review page). Same Support Bot model and mock as `/me/support/ask`, the
  same per-session limit (20 a minute); the Support Bot has no daily cap, so none is added. Questions are not stored.
- **(chosen by Claude)** The scoped prompt is the SME Support Bot prompt plus task rules: answer only about this task,
  its template's sections and the project's published rules (and how to submit, or for the Reviewer how to send back or
  approve); explain and give a generic example, never write the author's content; for the Reviewer, explain what to
  check and never decide; anything else gets exactly "I can only help with this task and its form. Ask me about a
  section, the rules for this case, or how to submit." Context, as data in the `<record source="this task">` and
  `<template>` tags: the template name and its generated guide, the slot brief, status and coverage tags, each
  section's title and whether it is filled (never the author's answers), the published agent-visible rules in force
  (ids and titles only; the task's snapshot first), and the review comments the person already sees (the author: the
  latest author-facing decision; the Reviewer: their own decisions). No off-topic pre-filter. The local mock answers
  from the help pack, the template guide and the context, and gives the refusal sentence when nothing matches.
- **(chosen by Claude)** On the task page and the review page, Tutorial and Help buttons sit above the page; Help opens
  a right-hand drawer with the scope note, four suggested questions (author or reviewer set), the conversation and an
  Ask box. The general floating Support Bot is removed from the task page (the review page never had it) and stays on
  Home.

## MVP1 step 5: Sourcing and Export to Recruiter (15 Nov 2026)

- **(chosen by Claude)** The recruiter pack is built from the project, never typed in: the role, pay and location from
  the frozen JD snapshot (the live JD before submit); requirements from the JD (mandatory skills, experience,
  education Required; added skills Preferred; a hand-picked JD with no mandatory skills keeps the job post's rule that
  the first skill is Required) and from the demographic profile (the JD's, else the project's filters in plain words);
  the questions from the author job post's question policy (owner-edited or the default, as candidates get them). The
  combined requirements question is shown as "how does their experience meet the requirements in section 2?" so the
  list is not repeated; "Tap all that apply" is dropped and the choices are listed. Evidence text per requirement is a
  fixed phrase per kind ("Role history with dates", "Highest qualification", ...).
- **(chosen by Claude)** The cheat sheet has the eight common sections (S1–S8) in plain words written for recruiters,
  plus the template form's first five field labels and the first field example the form provides, per section.
- **(chosen by Claude)** The pack is the author (SME) pack only. A Reviewer pack for Reviewer-route projects is not in
  the design; it can be added with `?role=REVIEWER` later.
- **(chosen by Claude)** Public names: every free-text value in the pack (project name, JD text, template examples) goes
  through `publicText`, which shows the internal product name as "ADI Forge" and the RL platform as "RL Gym". The PDF
  title, author, creator and producer are "ADI Forge".
- **(chosen by Claude)** Files: the sheet is `candidate-assessment-<project-slug>.xlsx` (slug: the project name with
  each run of other characters replaced by "-", case kept, as in the mockup); the PDF is
  `recruiter-pack-<project-slug>.pdf`. The sheet has a "Candidates" sheet (header row only, frozen, Yes/No drop-downs on
  every "Met?" column for 200 rows) and an "Instructions" sheet. Question headers are "Q1. <question>", cut to 180
  characters so they stay valid assessment keys. The PDF uses the standard Helvetica fonts (no font files), so
  characters outside WinAnsi are replaced; the sheet is embedded as a PDF file attachment.
- **(chosen by Claude)** Import (`POST /sourcing/people/import`): fields `projectId` and `role` come before the file;
  `dryRun` defaults to 0. Row 1 is the header; columns are matched by name (ignoring `*` and "(Gmail)"), so extra or
  reordered columns are fine; a sheet without First name, Last name and Email columns is refused (422 BAD_SHEET), as is
  one with no rows or over 1,000. Each row is checked with the same `SourcedPersonInput` schema and project rules as
  Sourcing → New (shared `sourcingTarget` + `createSourcedPerson`). A row whose email is already on the project for
  that role, or repeats an earlier row, is reported and skipped; other rows still import. Every other non-empty column
  except Agency is kept as the person's assessment `{header: value}`; Agency fills `agency`. The sheet is stored once
  and its key set on every person created from it. Each person gets the usual `sourcing.person_added` audit, plus one
  `sourcing.people_imported` with counts and the file hash (no names or emails). A dry run writes nothing and is not
  audited.
- **(chosen by Claude)** Console: the Sourcing list loads every person the caller may see once and filters in the
  browser (tab, or a search across both roles); the API's `q` search is unchanged. New uploads the profile, then the
  profile PDF and the assessment, and returns to the right tab. "Export to Recruiter" is a button on the project
  summary, shown for every project that is not a draft, cancelled or completed, until the four-tab project page lands.

## MVP1 step 8: console screens (15 Nov 2026)

- **(chosen by Claude)** The switch. Console pages read `newFlow` on the server from `GET /admin/forge-settings`; any
  failure or 403 (Reviewers, Finance) counts as off, and the layout reads it only for Admins and PMs. With it off every
  existing page renders as before (one extra settings read on the project page). No API change in this step.
- **(chosen by Claude)** Project page. With the new flow on, a non-draft project opens on the header and four tabs,
  chosen by `?tab=dashboard|people|tasks|policies` (plain links, default Dashboard). Drafts keep the wizard. The old
  summary's Overview rows are now `projectDetailRows` (same output) and are reused on the Dashboard, with Review route,
  Reviewers and Export to RL Gym inserted before Submitted. Tab counts: SMEs assigned / Required workers, tasks, rules
  in the latest published rule set.
- **(chosen by Claude)** Task labels. Task ID is `TSK-001`... by slot order (the API's list order), computed on screen,
  not stored. Task name is the first sentence of the slot brief (for example "Governing state: California (CA)"),
  since tasks have no other name before the author writes one. "Coverage by <selector>" reads the selector field and
  value from the same brief (case-selector slots: "Application type: Joint (JOINT). ..."; dimension slots: the first
  "label: value"), so v6 shows state and v7 application type without an API change. *(Step 9: the API now sends
  each row's `selector`; the brief is read only when a row has none.)*
- **(chosen by Claude)** Dashboard. Cards: Experts (assigned SMEs / Required workers), Tasks approved / total with the
  number waiting, Rule set (latest published version and its rule count, from `GET /policy/rule-sets`), Rework rate and
  active time (from `GET /dashboard`). Next step, first that applies: a task waiting for your decision (opens it), a task
  waiting for its Reviewer, experts still needed (opens Assign), tasks with no author, all approved (export), tasks in
  rework, else "Authors are working". Reviewers are the people assigned as Reviewer on the project, with an Assign link.
- **(chosen by Claude)** Tasks tab. "Assign SME…" is offered only on Open tasks with no author and lists the SMEs already
  assigned on the project (new people come in through the Assign screen); it calls `POST assignments/direct`. A status
  filter is added, as in the mockup. Changing an author (the API exists) has no control yet. The export area is the
  existing Export panel; its links for tasks that need fixing still open the earlier Task review page (route kept).
  *(Step 9: Change author is on the task page, and in the new flow the fix links open the new task page.)*
- **(chosen by Claude)** Assign screen at `/projects/[id]/assign`: one row per assignable person, a required Task select
  ("To author (SME)"; on the Reviewer route a Reviewer sees "To review (Reviewer)" with only the tasks they may review),
  Assign as SME (replaced by "SME places full" when full) and Assign as Reviewer (Reviewer route only). Matching skills
  shows the skills found in the recruiter's assessment, or "Not assessed yet".
- **(chosen by Claude)** Task page at `/projects/[id]/tasks/[taskId]/review` (the policy page keeps `.../policy`). The
  form is rendered from the template profile, section by section, with arrays of records as tables and unknown shapes
  as JSON; an Open task shows the sections with dashes. Comments are per section (S1 to S8 one by one; add more), and a
  note also counts as the author comment, as the API rules. The checklist shows when the API says it is required; the
  "distinct" confirmation only on Author → PM/Admin for a flagged task (the PM step of the Reviewer route does not need
  it); the coverage confirmation with an editable edge case when the API asks for it. On the Reviewer route the trail's
  Reviewer step offers "Assign reviewer…" (the project's Reviewers, never the author) while the task has an author, no
  Reviewer and is not decided, because the Assign screen hides people already assigned. Validate finds the task's
  approved record in `GET /export` and shows the latest result for it from the last runs.
- **(chosen by Claude)** Admin → Candidate app sign-in at `/admin/candidate-sign-in`: the New flow switch (On/Off) and the
  Offline/Online mode on one page. Admins save; PMs see it read-only. Offline is disabled with an explanation when the
  API says `offlineAllowed: false`. Save sends only what changed, so a stored Offline mode never blocks switching the
  flow where Offline is refused. ~~**Not implemented:** the design says changing the mode signs everyone out of the
  candidate app; the API (`forge/settings.ts`, `PUT /admin/forge-settings`) only audits the change, so the page does not
  claim it. Open for a later step.~~ **Implemented in step 9** (see "MVP1 step 9"): a mode change ends every candidate
  session of the client and the page says so.
- **(chosen by Claude)** Menus. With the new flow on: Home, Projects (Projects, Templates, Approved exports), Sourcing,
  Admin (all existing pages plus Candidate app sign-in) and Tutorials; Reviews, Certification, Partners, Payments and
  Requisitions are hidden from the menu only and their routes still open. Candidate app sign-in shows in Admin for
  Admins with the flow on or off (it is where the flow is switched on), and for PMs only with it on.
- **(chosen by Claude)** With the new flow off, the new Assign and task pages show a short note and a link back instead
  of calling the new-flow APIs (which answer `409 NEW_FLOW_OFF`).

## MVP1 step 6: candidate sign-in modes (15 Nov 2026)

Owner's design: docs/design/PROJECT-SCREEN-DESIGN.md, "Admin: candidate app sign-in mode". Everything below applies
only with `newFlow` on; with it off every sign-in behaves as before (the password routes answer 409 SIGN_IN_MODE, and
Forgot password still answers 202 and sends nothing).

- **(chosen by Claude)** Mode enforcement: Offline keeps `POST /auth/google` (the mock sign-in with email and name);
  `POST /auth/password` and `/auth/password/set` answer 409 SIGN_IN_MODE. Online makes `/auth/google` answer 409
  SIGN_IN_MODE ("Sign in with your email and password."). Production already refuses Offline in the settings; the dev
  token route stays registered only with the mock verifier.
- **(chosen by Claude)** Password sign-in finds the account through a SourcedPerson in this client with that email that
  was assigned at least once and is linked to an account (a released person can still sign in). With several accounts
  for one email, only the single one with a password counts. Every failure (unknown email, no password yet, wrong
  password) is 401 INVALID_CREDENTIALS with one message, verifying against a dummy hash when there is no password.
  An inactive account (403) and a missing 18+ confirmation on the first sign-in (400) are reported only after the
  password matched. Audit `candidate.signed_in_password` holds ids and `firstSignIn` only.
- **(chosen by Claude)** The set link is sent on every direct assignment path (assign as SME or Reviewer, and Change
  author) when the mode is Online, the account has no password and no unused unexpired set link. The email goes to
  the uploaded address inside the same command after the database work, as invites do, so a failed send undoes the
  assignment. Subject "Your ADI Forge account"; the link is `${CANDIDATE_APP_URL}/set-password/<token>`, 72 hours.
- **(chosen by Claude)** `POST /projects/:id/people/:sourcedPersonId/password-link` (Admin, or the PM who owns the
  project): Online only (409 SIGN_IN_MODE otherwise), for a currently assigned person (409 NOT_ASSIGNED); it deletes
  the person's unused set links (no schema change) and emails a new one, also when they already have a password.
  Audit `candidate.password_link_sent` with ids, `replaced` and `expiresAt`.
- **(chosen by Claude)** `POST /auth/password/set` checks the link before the password, so a weak password does not use
  up the link. Rule: at least 12 characters and no email local part (of 3 characters or more) from any address the
  account is known by (shared `candidatePasswordProblem`). Using a link marks every other unused link of that person
  used and signs out all their candidate sessions; it does not sign in.
- **(chosen by Claude)** Forgot password always answers 202 `{ok:true}`. A reset link (1 hour) is created and emailed
  only in Online mode for an email that signs in to an account (same lookup as sign-in, so a sourced but never
  assigned person gets nothing). A failed send is logged without the email and still answers 202. Audit
  `candidate.password_reset_requested` (actor SYSTEM, ids only) only when a link was created.
- **(chosen by Claude)** Candidate app: `/sign-in` picks the form with `signInVariant` (password, offline, classic). The
  Offline form is the existing simulated one, labelled "Offline sign-in (test environment): no password". New pages
  `/set-password/[token]` (no referrer sent) and `/forgot-password`.

## MVP1 step 9: QA smoke and finishing (15 Nov 2026)

- **(chosen by Claude)** QA smoke, new-flow pass. The job is parameterised by environment, so the pass is
  `QA_SMOKE_NEW_FLOW=auto|on|off` (default `auto`: run only when `GET /admin/forge-settings` says the client's new flow
  is on; a 403 or 404 there counts as not available). It runs after the earlier journey's steps, which are unchanged,
  as its own steps (`forge-settings` ... `forge-cleanup`, reported under `forge` in the same JSON line, counted in `ok`
  and the exit code). It never changes the client's settings, so it cannot switch the flow or the mode for others.
- **(chosen by Claude)** It needs Offline candidate sign-in (QA): Online would need the set-password email, which the
  job cannot read. Online is a FAIL of `forge-settings` with the reason, before anything is created.
- **(chosen by Claude)** Its project is `SYNTHETIC QA smoke (new flow) — <UTC date time to the second>` (project names
  are unique per client; seconds keep re-runs apart), on the same template as the earlier journey (or the same
  choice: newest published version, or `QA_SMOKE_TEMPLATE_ID`), review route `QA_SMOKE_FORGE_ROUTE` (default
  Author → Reviewer → PM/Admin, so the Reviewer path is covered; `SME_PM` covers the other). One SME authors every task:
  the per-expert cap cannot exceed the target and the template API does not expose the case selector, so the job
  first makes a one-task project; when the template makes more tasks than that (KYC v6: five states) it cancels it at
  once and makes the real project sized to that count (named `... (5 tasks)`).
- **(chosen by Claude)** Policy without extraction: the same synthetic policy is uploaded and the PM writes one rule
  that quotes it (`POST /policy/rules`), reviews it and publishes the rule set, so tasks can cite a published rule and
  the pass makes no extraction call. The earlier journey still covers live extraction.
- **(chosen by Claude)** People: a synthetic SME and Reviewer per run (`smoke-forge-sme-<timestamp>@praxis.test`,
  `smoke-forge-rev-<timestamp>@praxis.test`, first name SYNTHETIC, agency `SYNTHETIC QA smoke`), uploaded through
  Sourcing → New and assigned to every task. They sign in with the mock Google (Offline) sign-in, accept the current
  terms (missing terms: FAIL "must be published before anyone signs in"), and Home must list every task as New, then
  In review after submit, Accepted after approval. Authoring uses the earlier journey's synthetic case builder and
  pre-check binding, with no assistant call (one embedding per submit is counted).
- **(chosen by Claude)** Decisions are people's: the Reviewer passes each task (checklist, duplicate and coverage
  confirmations only when the API asks), the PM approves each. Before each approval the job checks export is still
  closed with "n of N now", and after the last that it is open and lists every task. It never calls export or
  validate, so it never reaches RL Gym. Cleanup signs the two candidates out (`POST /me/logout`) and cancels the
  project unless it completed; append-only records stay, as in the earlier journey.
- **Found while testing, not changed:** a second earlier-journey run in the same database submits the same golden case
  again, so its review is refused with `DUPLICATE_DECISION_REQUIRED` (the earlier journey's review step sends no
  duplicate decision). This is the earlier journey's behaviour and is left as it is; the new-flow pass sends the
  duplicate decision when the API flags a task.
- **(chosen by Claude)** Task selector. `ForgeTaskRow.selector` is `{field, value, label} | null`, from the task's slot:
  a case-selector slot gives the form field's label and the option's label ("Governing state", "CA",
  "California (CA)"), a dimension slot its first tag in dimension order with the dimension label, an edge-case slot
  "Edge case", an open slot `{field: '', value: '', label: 'Open slot'}`, no slot null. The field is optional in the
  type so a console reading an older API falls back to the brief parser.
- **(chosen by Claude)** Sign-out on mode change. When `PUT /admin/forge-settings` changes `candidateSignIn`, every
  open candidate-app session of the client is revoked in the same transaction (SMEs and Reviewers; other clients and
  console sessions untouched), audited `candidate.sessions_ended` with `{reason: 'sign_in_mode_changed', count}` only.
  The response adds `candidateSessionsEnded`. Switching only `newFlow`, or saving the same mode, signs nobody out; a
  replay with the same Idempotency-Key does nothing more.
- **(chosen by Claude)** Change author. The control is on the task page for Assigned, In progress and Rework tasks
  with an author (as asked), but the design and the API allow a change only before the author starts, so it is
  enabled only for Assigned and shown disabled with "The author can be changed only before they start the task." for
  the other two (the API would answer `AUTHOR_STARTED`). It lists the project's other SMEs (never the author or a
  Reviewer), asks to confirm, then calls `POST /projects/:id/tasks/:taskId/author`; errors show inline.
- **(chosen by Claude)** With the new flow on, the export panel's "needs fixing" links open
  `/projects/[id]/tasks/[taskId]/review` (the Tasks tab's panel is new flow only); the project summary's panel, used with
  the flow off, keeps `/review/tasks/:id`. The recruiter page's back link goes to `/projects/[id]?tab=people` with the
  flow on, else to the project.
- **Runbook:** `docs/design/MVP1-RUNBOOK.md` (switching the flow, Offline and Online, Terms first, the PM/Admin order,
  the QA smoke command).
- **(chosen by Claude)** CI fixes for PR #73. `GET /me/tasks/:id/conversation` now reads the task and its latest run in
  one REPEATABLE READ transaction. Read separately, a run that finished between the two reads came back as done without
  its proposal, so the chatbot stopped polling and never showed Confirm changes (the intermittent conversation-browser
  failure; the route is unchanged from main, so main had the same race). The template page's tutorial button is now
  "Save tutorial": step 7 put a second "Save" on the page beside the Meta-Compiler's Save. The e2e smoke tests expect
  the public names (ADI Forge, RL Gym).

## MVP1 deploy: e2e failures on main 952f17d5 (15 Nov 2026)

- **(chosen by Claude)** The nightly QA deploy stopped on 4 e2e failures (run 43711501765). None was a change in app
  behaviour; all were `next dev` compiling a route on its first request while a test waited. The traces show it: the
  Meta-Compiler page `/templates/[id]` took 12.7 s to compile for one worker, and the other worker's pay-run Approve
  call, proxied through the same dev server at that moment, never returned (m10 pay run); `/projects/new` (4.7 s, smoke),
  `/review/tasks/[id]` (4.5 s, journey) and the factory-blueprint read (journey Reset) used up their 5 s expectations.
  MVP1 made these pages larger, so the first compiles got slower; the PR #73 run was lucky on timing.
- **Fix:** an e2e global set-up (`e2e/warm-up.ts`) requests every page of the console and the candidate app once, after
  the servers start and before any test, so tests never wait on a first compile. It finds the pages from the app
  folders (no list to maintain), never fails the run, and is skipped against a deployed environment. No test assertion
  or timeout was changed, and no app code.
- **(chosen by Claude)** The m10 pay-run test now cancels, through the Finance API, a run an earlier attempt left part-way
  for its week, then builds the week again. Before, a retry found the first attempt's confirmed run and failed on "Finance
  cannot approve before a PM confirms" for that reason alone, hiding the real first failure.
- **Owner, 15 Nov 2026:** "On the new flow." and "Again the old flow is irrelevant". Each failing test was judged against
  the MVP1 new flow. None asserts old-flow behaviour that MVP1 changed. The smoke test accepts the Admin landing on Home
  ("Welcome, …"): it never checks the landing page, and goes on through the Projects menu and New project. It failed
  only because both pages were still compiling (4.6 s and 4.7 s) when its 5 s check ran. All three failures that were
  retried passed on retry with unchanged code, so no test was rewritten.
- **(chosen by Claude)** The PR's first CI run showed the warm-up working (every page compiled in 169 s before the
  tests), but three tests still needed a retry, for test-timing reasons the compile had been hiding. (1) Smoke: MVP1
  Home has its own "New project" link, so after clicking Projects the test found Home's link and clicked it while the
  Projects navigation was still in flight. The test now waits for `/projects`, then for `/projects/new`, as the new-flow
  design intends (Home first, Projects through the menu). (2) Journey: the Reviewer's click on a queued task now waits
  for the review page's URL before looking for the title. (3) The m10 partner sign-in now waits for the form to hydrate,
  as the other two partner sign-ins and `staffLogin` already did; it was submitted before hydration and stayed on the
  sign-in page. The candidate mock sign-in in `smoke.spec.ts` gets the same hydration wait (it failed once on PR #76's
  run with the same symptom). No assertion was removed or relaxed.

  sign-in page. No assertion was removed or relaxed.


## KYC v7 and generic case selector (15 Nov 2026)

- **(owner)** A new template or version is data, not code. KYC v7 (application type) arrived as an RL Gym template
  proposal: `caseSelector {field: product, source: S1.applicationType, values: individual, adult_joint, teen_joint,
  custodial}`, no coverage, target 4, form `golden-kyc-application-type-v1` v3. It is supported with no
  template-specific code; a made-up `risk_tier` template (three values) is tested the same way.
- **(chosen by Claude)** Intake. `caseSelector` gains optional `labels` (value → display label); every key must be a
  selector value. Selector problems (shape or unknown keys, a source that is not a required pick list of the form,
  empty, duplicate or unmatched values, labels for unknown values, a target that is not one per value, coverage or
  edge-case quotas, outputs not from template execution) now carry the code `TP_CASE_SELECTOR_UNSUPPORTED` (was
  `TP_FORM_INVALID`) with a fix text; the code is listed in the contracts. The proposal is refused whole and creates
  nothing. Field types and form IDs keep `TP_FIELD_TYPE_UNSUPPORTED` and `TP_FORM_ID_TAKEN`. The earlier
  `praxis.template_spec.v1-proposed` format is unchanged.
- **(chosen by Claude)** Slots. The existing one-slot-per-value path is the generic path (v6 already used it). Each
  slot's `case` now also stores `label`: the template's label, else the form option's, else the value. The field name
  shown is the form field's label, else the field humanised (`risk_tier` → "Risk tier"). A value is shown with its code
  in brackets only when the value is a short upper-case code ("California (CA)"); otherwise the label alone ("Joint",
  never "Joint (adult_joint)"). So v6 briefs and Tasks-list labels are unchanged, and v7 shows Single, Joint, Minor
  (joint with adult), Custodian. The v7 brief reads "Application type: Joint. Write this reusable task for Joint only;
  set Application type to Joint." Task count and required workers follow the values count as for v6 (the template's
  `defaultDistinctTarget` is the values count).
- **(chosen by Claude)** Authoring. The author form shows the selector field read-only with the slot's label and "Set by
  this task. It cannot be changed."; the editor always writes the slot's value. The API refuses a save (`PUT
  /me/tasks/:id`) or an expert edit that puts another value there (`422 CASE_SELECTOR_LOCKED`, "This task is for
  Custodian. That choice is set by the task and cannot be changed."); an empty field may be saved. An accepted
  assistant proposal never changes it (the slot value is written back). The submission check `case.selector` is
  unchanged. This applies to v6 too: a v6 author can no longer pick another state in a draft (the submission check
  already refused it).
- **(chosen by Claude)** Console. `ForgeTaskRow.selector.label` uses the stored slot label, else the template's
  labels, else the form's option label. The Dashboard reads "Coverage by application type" for v7; no web code
  changed.
- **(chosen by Claude)** Export. As built in MVP1 step 4, plus: a value that is not one of the template's values is
  `GENERIC_CASE_SELECTOR_UNKNOWN`, and a slot made for another selector field is `GENERIC_CASE_SELECTOR_MISMATCH`. When
  any task of a selector template has a selector problem, none of that template version's tasks is sent (the others
  get `GENERIC_CASE_SELECTOR_BATCH_BLOCKED` with the reason), so an export never silently lacks a value. v6 packages
  stay byte-identical (`CASE_SELECTOR_IN_STATE_PACKAGES = false`; the golden hash test is unchanged). The v6 exception
  is keyed on the field name `governing_state`, so a future template that selects by `governing_state` also gets no
  `case_selector` until RL Gym confirms v6 should carry it.
- **(chosen by Claude)** Public names: export problem messages said "Anvil" and "Praxis"; they now say RL Gym and ADI
  Forge, and `generic-package.ts` and `tasks/definitions.ts` are on the public-names guard list.
- **What v7 declares that Authoring does not act on:** `contractStatus: requires_confirmation` is shown on the author
  form as "field contract awaiting domain-owner confirmation" (as for v6) and does not block projects.
  `exportCapabilities {executable: false, blockers: [...]}` is stored with the form and read by nothing: whether RL Gym
  takes the tasks is decided by RL Gym's own validation at export. `S1.exampleGoverningState` is exported as
  `coverage.example_governing_state` only, by its fixed key, as agreed for v7.

## QA seed projects job: `qa-seed-projects` (15 Nov 2026)

- **(owner, via the DevOps session)** The RL Gym team asked for two seeded synthetic projects for Authoring QA in the
  MVP1 new flow on KYC v6: "SYNTHETIC QA lifecycle — KYC v6" (tasks New, In progress and Submitted) and "SYNTHETIC QA
  all-approved export — KYC v6" (every task Submitted). Approvals happen only by the owner in the console, never by
  script. Review route Author → PM/Admin. Synthetic people through Sourcing and Offline sign-in; dry run by default,
  `--apply` with `QA_SEED_PROJECTS_CONFIRM=create-synthetic-projects`; never production.
- **(chosen by Claude)** **Reuse the smoke job's new-flow code.** The API session (named actors, rate-limit waits,
  secret redaction), project creation, the hand-written rule, Offline sign-in with terms, and authoring are now exported
  helpers in `qa-smoke.ts` (`apiSession`, `createForgeProject`, `publishSyntheticRule`, `forgeCandidateSignIn`,
  `draftTask`, `submitTask`, `authorAndSubmit`, `cancelForgeProject`); `qa-smoke` uses the same helpers unchanged in
  behaviour.
- **(chosen by Claude)** **One synthetic SME per task**, with a fixed email per project and slot
  (`qa-seed-<project>-sme-<n>@praxis.test`), so each task has its own author and a re-run finds the same people. A
  project's SME places are target ÷ per-expert cap, and a case-selector template makes one task per value whatever the
  target, so the job reads the draft project's task rows and sets the target to their number (per-expert cap 1) before
  it submits. No probe project is made or cancelled.
- **(chosen by Claude)** **The all-approved project has five tasks, not 2–3.** KYC v6 makes exactly one task per
  governing state (five), whatever the project's target (13 Nov 2026 rule), so the requested 2–3 is not possible on this
  template. On a template without a case selector the job would use a target of 2.
- **(chosen by Claude)** **Lifecycle states by slot order:** tasks 1–2 Submitted, task 3 In progress (draft saved with
  the synthetic case, no pre-check, no submit), the rest New. The owner approves one of the two Submitted tasks.
- **(chosen by Claude)** **Tasks cite the rule through the rule set.** The KYC v6 form has no policy-citation field
  (its contract has no `policies`), so the case body cannot name the rule; each project's published rule set (one
  reviewed rule `R-NW-2.1` quoting the synthetic policy) is every task's policy (`GET /tasks/:id/policy`). No
  extraction, so no LlamaExtract cost.
- **(chosen by Claude)** **Idempotent by name, forward only.** A re-run finds each project by its exact name, reuses its
  rule (publishing the rule set only if missing) and its sourced people, and moves a task only forward
  (New → In progress → Submitted), never past Submitted and never back; a task the owner decided (Accepted, Rework,
  Rejected) or that someone else authors is left as it is and noted. A same-named project that is cancelled, completed,
  on another template or on another review route is an error, never duplicated.
- **(chosen by Claude)** **Report without names or emails.** Per task: task ID, slot label, state, SME status, target
  state, the author's Sourcing person ID, and for Submitted tasks the console approval link
  `/projects/<projectId>/tasks/<taskId>/review`. Paid calls are embeddings only (about $0.0003 per submitted task).

## Approved terms as seed data; menu clean-up (15 Nov 2026)

- **(owner)** The three terms the owner published in QA on 15 Nov 2026 (`contributor`, `confidentiality_ip`,
  `data_use`, v1) are seed data in `apps/api/prisma/seed-data/terms/<key>.json`, byte-exact from the QA export
  (sha256 e0fd5432…, 1b3ad22a…, 8bc7857a…). The `seed` job publishes them on a fresh database instead of placeholders.
- **(chosen by Claude)** Create-only, like an Admin publishing: a key with no document gets version 1; a placeholder
  gets the approved text as the next version; an approved version (including any later Admin edit) is never
  overwritten. A key without a file falls back to the placeholder. `SEED_TERMS_DIR=none` seeds placeholders only, which
  the tests that exercise placeholder behaviour use.
- **(chosen by Claude)** The text is kept exactly as published, including two unfilled brackets ("[contact email]" in
  Contributor terms, "[retention period]" in Data use). Fixing them is the owner's call: publish a new version in
  Admin → Terms and update the seed files.
- **(owner)** Certification, Partners and Payments are hidden from the console menu whatever the new-flow setting;
  the routes stay.

## Rubric recommendations in Authoring: plan (15 Nov 2026)

Plan: `docs/plan/PLAN-RUBRIC-RECOMMENDATIONS.md`. Owner spec: `docs/prd/PRD-RUBRIC-RECOMMENDATIONS.md`. **Awaiting the
owner's approval; no code yet.**

- **(chosen by Claude)** Everything sits behind `RUBRIC_RECOMMENDATIONS_ENABLED` (default false), including D8 seeding.
  Model wording sits behind `RUBRIC_AI_ENABLED` (default false). With the defaults, nothing changes in QA and no paid
  call is possible.
- **(chosen by Claude)** Derivation is deterministic, from the selected template version's own field definitions
  (contract pointers, field types, workflow graph, output schema, then a labelled heuristic), never from section
  numbers. Unclassified fields are listed under "Sources not used". The AI only writes wording, labelled; it never
  sets IDs, scoring, applicability or sources.
- **(chosen by Claude)** Derivation metadata, source links (with snapshot hashes) and runs go in new append-only tables
  (`RubricRecommendationRun`, `RubricCriterionAnnotation`), never in `TaskInstance.output`. That's what keeps the
  RL Gym package and `ApprovedTaskRecord.contentHash` byte-identical. Restore uses the existing `TaskSubmission`
  history.
- **(chosen by Claude)** On a template with an evaluator map (KYC v6/v7), a new criterion stays **internal only**,
  labelled "not sent to RL Gym", until a contract change is agreed.
- **(chosen by Claude)** Coverage gaps, unresolved items and duplicate weighting are warnings in S7 and the pre-check.
  They aren't new blockers, and there's no new approval stage.
- **(chosen by Claude)** D8 "template default, SME edits" is the base layer: S7 is seeded from the evaluator map's IDs
  (read-only). Defaults come from an optional `criterionDefaults` key on the criterion field definition (template data,
  validated against the field's scale). Old template versions are unchanged. Fallback: IDs, a name derived from the ID
  (labelled) and blank anchors.
- **(chosen by Claude)** Weights and thresholds come only from structured template data. v7's "weight 5 each" is help
  prose, so it's shown as a linked note and not applied.
- **(chosen by Claude)** The policy rule annotations from PR #81 (mandatory marking, applies-when, responsible actor)
  are used through an interface when present. Without them the fallback is `PolicyRule.required`, and applicability is
  UNKNOWN where the rule body doesn't say. No hard dependency.
- **(owner, D9)** The technical criterion fields get a source instead of free typing. Evaluator kind and version are
  auto-filled, read-only, from `execution.evaluators[]`: kind is `capability.id`, which is what the existing submit
  check requires (the old help text's "e.g. run_evidence" was wrong). Evidence or rule links are a picker of the task's
  rules, step IDs and evidence IDs. Output field, Comparison and Expected value are shown only for evaluators that
  compare the output; Output field is then a picker from the output schema. Help text says "RL Gym".
- **(chosen by Claude)** D9 keeps values already saved: an unknown link or a value on a hidden field is flagged, never
  stripped, so stored and exported bytes don't change. It sits behind the same flag.

## Simplified rubric editor combined with rubric recommendations, D8 and D9 (15 Nov 2026)

Owner spec: `docs/prd/PRD-SIMPLIFIED-RUBRIC-EDITOR.md`. It's combined into `docs/plan/PLAN-RUBRIC-RECOMMENDATIONS.md`
(sections 2, 14 and 15). Mockup for approval: `docs/design/mockups/rubric-editor.html`. **Awaiting the owner's approval of
the mockup and the plan; no feature code yet.** Where the specs conflict, the simplified-editor spec wins on what the
author sees, and the recommendations spec wins on derivation and storage.

- **(chosen by Claude) Field list:** the editor shows the owner's 9 fields in order. Step/role and skill appear in the
  "Derived from" chain, exceptions in the Change dialog, "why suggested" under the links, and unresolved items in
  the to-finish list. No extra top-level fields.
- **(chosen by Claude) Whole-task failure:** only what the template supports is offered. For KYC v6/v7 that's "a Fail
  (0) on this criterion fails the whole task" (S7 scoring rule). "Partial triggers it" isn't offered. A behaviour the
  Fail doesn't cover is kept as a note and flagged "Evaluation setup needed". Only the existing `critical` flag is
  exported.
- **(chosen by Claude) Criterion name:** the ID is read-only. The name is editable (as today) with "Reset to template"
  and an "Edited from template" marker. This replaces D8's read-only name, following the later spec.
- **(chosen by Claude) Applicability:** the editor's four kinds (required throughout, required when, permitted option,
  human officer or other role), plus UNKNOWN for derived requirements. The template's own Not applicable, Unknown and
  missing-evidence treatment is unchanged in the export.
- **(chosen by Claude) One link control:** "Derived from" replaces D9's separate "Evidence or rule links" picker.
  Confirmed links of exportable kinds (rule keys, step IDs, evidence IDs) fill the existing `evidenceRefs`; unconfirmed
  suggestions don't. `evidenceRefs` is shown read-only under Technical settings. Saved values are kept.
- **(chosen by Claude) Technical settings:** collapsed and read-only in "Technical grading settings · From template",
  with "Not used" rather than hidden (D9 said hidden). Filled only from the exact template mapping. With no mapping:
  "Evaluation setup needed". "How it will be checked" never says "Ready".
- **(chosen by Claude) Weights:** shown read-only from structured template data only (D8 `criterionDefaults`, groups,
  `weightTotal`). The mockup assumes a v7 version with D8 defaults (weight 5). Plan option B stays the owner's choice
  for today's v7.
- **(chosen by Claude) Suggested additions:** shown separately and labelled AI suggestion / Internal only / Evaluation
  setup needed. They never enter `S7.criteria` on a fixed evaluator map.
- **(chosen by Claude) Mockup data:** the Custodian task on KYC v7, with real criterion IDs, scale, tools and S5 steps.
  Anchor text is from the QA cheat sheet and is shown as D8 template defaults. Policy rule numbers and passages are
  illustrative and labelled as such.

## Rubric editor "make it simple": task-level sources as checkboxes (15 Nov 2026)

Owner direction, relayed by the DevOps session. The S7 criterion's lower block (Critical, Evidence or rule links,
Evaluator kind and version, Output field, Comparison, Expected value) is replaced, for the SME, by one task-level list:
"Sources used for this task", made of real checkboxes. See plan section 16 and the mockup.

- **(owner)** The sources are checkboxes. The policy documents and versions selected in S4 and the template
  references start ticked. The SME can untick a source. "Add another source" adds a ticked row chosen by readable
  name. No typed IDs.
- **(chosen by Claude)** "Derived from" stays on each criterion as small automatic, read-only chips. They're built
  only from ticked sources and the task's own sections. The SME doesn't confirm or remove them, which replaces the
  earlier per-link ✓/✕. "Source link needed" sends the SME to "Add another source".
- **(chosen by Claude)** "Critical" is replaced by the editor's Whole-task failure field (same exported flag), not
  removed: the simplified-editor spec requires it.
- **(chosen by Claude)** The editor no longer writes `evidenceRefs`; values saved earlier are kept. This supersedes
  the decision that confirmed links fill `evidenceRefs`, and keeps exported content unchanged.
- **(chosen by Claude)** S8 "Sources used" on v7 shows the same list. When the field is empty it's filled with one
  readable line per ticked source. Existing text is never overwritten. The field is found from its definition, not
  its section number.
- **(chosen by Claude)** The source list is internal (`RubricTaskSources`, append-only, audited) and isn't exported.

## One mockup for the whole SME task form (15 Nov 2026)

`docs/design/mockups/rubric-editor.html` is renamed `docs/design/mockups/sme-task-form.html` and now covers the whole
KYC v7 SME task form (plan section 17). It's awaiting the owner's approval; no feature code yet.

- **(chosen by Claude)** In S4 the SME picks **documents, not individual rules**. Each picked document brings its
  applied rules. This matches the S4 item shape: Policy ID, Version, Publication reference and SHA-256 are
  document-level. Rules show read-only under "Show rules", with the PR #81 marking.
- **(chosen by Claude)** The S4 picker shows only published documents and their applied rules. Draft, unapplied and
  extraction-state rules are never shown to the SME.
- **(chosen by Claude)** S4, "Sources used for this task" (S7) and S8 "Sources" are linked. Picking a policy in S4
  adds a ticked source, and S8 shows the ticked list. There's one list, not three.
- **(owner, D3)** The declaration text is exactly "I won't use real customer, employer or account information." The
  rule is unchanged.
- **(chosen by Claude)** The S4 picker design is shared with the policy-annotations session (PR #81) through the
  side-session notes, using its six marking labels and chip colours, so both mockups match.
- **(agreed with the PR #81 session)** The S4 picker and the Policies-page mockup match: the six marking labels; chip
  colours (Mandatory teal; when applicable and permitted blue; needs clarification amber; required reference and
  other grey); rows with a jurisdiction chip, "N rules applied" and "Show rules".
- **(chosen by Claude, to confirm with RL Gym)** S4's read-only Policy ID, Version, Publication reference and SHA-256
  come from the project policy manifest identities (PR #81: document id, `rs<set>.d<doc>`, "project rule set vN",
  `sha256`), not from the GB-01…GB-07 identities RL Gym supplied with v7. This gives one source of truth. RL Gym
  confirms which identities its v7 grader expects before S4 ships. The mockup's GB-style values are example data.

## Rubric editor and recommendations: build (15 Nov 2026)

The owner approved the SME task-form mockup and the combined plan. This is built on branch
`claude/rubric-recommendations`, behind `RUBRIC_RECOMMENDATIONS_ENABLED` (off) and `RUBRIC_AI_ENABLED` (off).

- **(chosen by Claude)** The first visit to S7 runs a rules-only derivation (no model) so that every link has a
  snapshot. "Refresh suggestions" reruns it. The same inputs reuse the earlier run, and the reuse is audited.
- **(chosen by Claude)** S8 "Sources": the field shows the ticked list read-only, with a one-click "Fill the field
  below from this list" when the field is empty. It is not filled automatically: that text is agent-visible, so the
  author does it with one click. Existing text is never overwritten. This refines the earlier "filled when empty".
- **(chosen by Claude)** Policy rule annotations (PR #81) are read through `RuleAnnotationSource`. Until PR #81 is
  merged, that returns none: rules show without a marking, and applicability falls back to "Required throughout" when
  a workflow step supports it, else "Undefined". Wiring PR #81's table in is a one-function change, done after it merges.
- **(chosen by Claude)** Matching criteria to sources is deterministic: shared word stems with light suffix stripping,
  at most two links per role and five in all. On KYC v7, which has no default text, some criteria get few links and
  show "Source link needed". That is deliberate: nothing is invented.
- **(chosen by Claude)** D8 and D6 submit checks (`rubric.template-criteria`, `policy.library-reference`) and the D9
  evaluator normalisation on save run only with the flag on. With it off, saving and submitting are exactly as before.
- **(chosen by Claude)** The Criterion item's "Critical" flag is labelled "Whole-task failure" in our help text. The
  key and its meaning are unchanged.
- **(owner, D3)** Before you start and the submit panel use exactly "I won't use real customer, employer or account
  information." with the flag on. The `syntheticOnly` / `syntheticDeclaration` API fields are unchanged.
- **(chosen by Claude)** D5 for template text: with the flag on, template help is shown through `publicText()`
  ("Anvil" becomes "RL Gym", "Praxis" and "ADI-Labs" become "ADI Forge"). The stored template is unchanged, so its
  hashes are too. The arrival check for new templates (D5 part 1) is not part of this work.
## Policy rule classification, mandatory marking and annotations (15 Nov 2026)

Spec: `docs/prd/PRD-POLICY-RULE-ANNOTATIONS.md` (owner, verbatim). Plan: `docs/plan/PLAN-POLICY-RULE-ANNOTATIONS.md`.

- **(owner)** The plan was approved as proposed:
  - An additive `praxis.anvil.project_policy_annotations.v1` document. The v1 manifest is unchanged, and the new
    document stays "proposed" until RL Gym agrees in writing; the owner sends
    `docs/anvil/RL-GYM-POLICY-ANNOTATIONS-CHANGE-NOTE.md`.
  - An automatic AI annotation pass after every extraction, plus a "Suggest annotations with AI" button.
  - A1: "Apply to project" means "include this rule version, with its annotation, in the published set", not
    "mandatory".
  - A5: an applied rule classified Unresolved may publish only when it is marked Needs clarification. Any other
    applied rule with an unknown type still blocks as "incomplete".
- **(owner, defaults in plan §9)**
  - Editors are exported as an opaque user ID plus role.
  - `severity` stays `high` in v1.
  - The new preview checks warn and never block.
  - The RL Gym review is used as test data only.
  - D6 is out of scope.
- **(chosen by Claude)** **Annotation stored in the rule body.** It is the optional `PolicyRuleBody.annotation`, never
  defaulted, so existing content hashes and published digests are unchanged. Editing it goes through `editRule`, so an
  applied rule gets a new draft version that must be ticked again. The append-only `PolicyRuleAnnotationRevision`
  table (trigger) keeps every AI suggestion and author edit, with annotation version, role and time. Omitting the
  annotation on a save keeps it, so older clients never drop one.
- **(chosen by Claude)** **Classification and requirement type.** `classification` is the source of truth. The old
  `requirementType` follows it (applicability_precedence → definition, unresolved → unknown), and the editor hides the
  type selector on annotated rules.
- **(chosen by Claude)** **Links are declared on one rule.** The reverse direction is computed when the rules are read
  (`linkedFrom`, export `linked_from`). The plan said both sides would be kept in sync on save, but writing the
  reverse link into the other rule would un-apply that rule as a side effect. The prompt asks the model for both
  directions (threshold definitions and the rules that use them). The preview also flags an applied rule whose
  threshold definition is not applied.
- **(chosen by Claude)** **When an AI suggestion is used.** It is adopted only on a Draft or Needs definition version
  whose annotation is absent or an unedited AI suggestion. Otherwise it is stored as "offered" (`adopted: false`) and
  shown as "Use AI suggestion". An applied rule is never changed by AI.
  - A compound statement that is not found word for word in the document is dropped.
  - Links to unknown rule keys are dropped.
  - A run is idempotent per run ID and counts toward `POLICY_AI_DAILY_CALL_CAP` as one assistant run. Over the cap it
    is skipped and audited.
- **(chosen by Claude)** **Define with AI on an unannotated rule** queues the same annotation pass for that one rule
  (worker). The plan said Define would return the annotation in its own call; queueing it reuses one prompt and one
  validation path.
- **(chosen by Claude)** **Export provenance is derived, not frozen.**
  - The AI suggestion shown is the current revision when it is unedited; otherwise it is the newest AI revision before
    the author's edit.
  - The approval is the reviewed version's `reviewedById`/`reviewedAt`.
  - Both read immutable rows, so the same published state gives the same bytes. Rule-set content is unchanged.
- **(chosen by Claude)** **Applicability filter.** "Show rules for application type / governing state" on the Rules page
  uses `ruleApplicability` from `packages/shared`. Out-of-scope rules are hidden and unknown stays visible. The model
  is given the template's case-selector values (KYC v7: individual, adult_joint, teen_joint, custodial), never the
  project name.
- **(chosen by Claude)** **The retired `required` flag.** The column stays. The API still accepts `required` and ignores
  it, and no screen shows it; the preview's "marked required" count became counts per marking.
- **(chosen by Claude)** The console user guide has no policy chapter yet, so none was added. The Rules page and the
  rule page explain the annotations in place.
- **(owner, 15 Nov 2026)** **Policies-page mockup approved.** `docs/design/mockups/policy-rules.html` (PR #81) was
  approved before release. The build follows it on these points:
  - **D4:** the rules prompt has a short placeholder, a "Use this example" link, and a "Type what the template needs"
    hint beside the disabled button.
  - **D7:** no cost or budget figures on the Policies page, Admin included. Costs are still recorded by the API for
    the planned Admin "Usage and costs" page; only the "budget is used up" notice remains.
  - **Suggested rules:** they show Accept and Reject. Accept is the Apply tick ("Define with AI, then accept" when
    fields are missing). Reject only hides the suggestion in that session, and the rule stays unapplied.
  - **Filter:** a new "Applied only" filter.
  - **Published versions:** listed with their rules per marking; `GET /policy/rule-sets` gains `markingCounts`.
  - **Out of scope here:** the mockup's "Owner decisions" step shows the A1/A5/AI choices for review only and is not a
    product screen. The S4 picker (step 7) belongs to the SME task form (PR #82), and the rule drawer stays the existing
    rule page (navigation preserved, spec §0).

## MVP1 QA defects in one PR: non-integration scope (15 Nov 2026)

The owner, 15 Nov 2026: "Now combine all the defects into one PR and start coding. Again no integration with Anvil is
needed. Just work in non Integration model." This approves both mockups (PR #81 Policies, PR #82 SME task form). One
branch, `fix/mvp1-qa-defects`, builds: the policy rule annotations, the rubric editor and recommendations, and defects
D1 and D3–D9. D2 (tutorial video) is out: it needs a decision on how videos are generated and what that costs.

- **(owner)** **No RL Gym integration change.** The proposed `praxis.anvil.project_policy_annotations.v1` document,
  its endpoint, contract files, schema script and change note are not taken. This supersedes the "additive document"
  line in the annotations section above. Annotations stay internal. The export modules are byte-for-byte the same as
  `main`, and the pinned v6 package hashes and the v7 export tests still pass.
- **(owner, via PR #81's recommended options)** The automatic AI annotation pass after extraction plus "Suggest
  annotations with AI"; A1 ("Apply" means include, not "mandatory"); A5 (an applied Unresolved rule publishes only when
  marked Needs clarification).
- **(owner)** **AI in QA uses Gemini on Vertex**, the same route as SUITABILITY_MODEL and PROFILE_MODEL (QA has no
  Claude quota). `POLICY_AI_MODEL` and `RUBRIC_AI_MODEL` are empty in `.env.example`. An empty value follows a Gemini
  `AUTHORING_MODEL`. Rubric wording is behind `RUBRIC_AI_ENABLED` (off). Tests use mocks and never call Vertex. AI
  output is a labelled suggestion that a person accepts.
- **(chosen by Claude)** **Which changes are behind the flag.**
  - Always on: D1, D3, D4, D5 (display), D7.
  - Behind `RUBRIC_RECOMMENDATIONS_ENABLED`: D6, D8, D9 and the rubric editor (with their submit checks and the D9
    save normalisation). The flag is off in code and tests by default. QA turns it on with the owner's yes, so other
    environments and the existing jobs see no change until then.
- **(chosen by Claude)** **D1.**
  - A case-selector template's target can't be above its number of cases. The form caps the target and says why;
    the API refuses a higher target with `TARGET_ABOVE_CASES` on create and edit, and clamps the template default.
  - Resource assignments list sourced SMEs who hold no task, as "No open task left" when every task is taken, else
    "Not assigned yet".
- **(owner, D3)** The declaration reads exactly "I won't use real customer, employer or account information." on
  Before you start and at submit. The API's `syntheticOnly` and `syntheticDeclaration` fields are unchanged.
- **(owner, D5 non-integration)** No arrival-check change. Template text (labels, help, section titles, primary
  work, verification, human gate) is shown through `publicText()`: Anvil becomes RL Gym, and Praxis or ADI-Labs becomes
  ADI Forge. The stored template, and so its hashes, are unchanged.
- **(owner, D8 non-integration)** The owner's 20-criterion KYC table (names, Pass/Partial/Fail, weight 5 each,
  critical on identification_verification, screening and decision) is kept in Authoring. It's in
  `apps/api/src/tasks/rubric/defaults/golden-kyc-rubric-v1.ts`, keyed by the `golden-kyc-rubric-v1` evaluator, and
  applies to v6 and v7. It is used only when a template carries no defaults of its own. The SME can edit it and reset
  to the default; reviewers see what changed. This settles plan option B: weight 5 now comes from these defaults.
- **(chosen by Claude)** **The D6 library check is a warning.** The S4 picker stops SMEs typing references, but the
  `policy.library-reference` submit check warns rather than blocks. RL Gym hasn't confirmed which identities its v6/v7
  grader expects (manifest or template-supplied GB IDs), and the QA smoke job still types the template's identities.
- **(chosen by Claude)** **Marketing keeps its conventions.**
  - Levels 0–4, groups A–G, critical rules CR-01..CR-06, and no KYC defaults.
  - In the editor, Weight and Group are editable where the template doesn't set them. A criterion-level whole-task
    failure is flagged "Evaluation setup needed".
  - The golden Marketing test runs end to end with the flag on.
- **(chosen by Claude, D10)** **Pay before the first save.**
  - On Projects → New → Job description, "Generate from the template" shows the generated JDs with editable Wage
    per task, currency, location type and location before the draft exists.
  - The values are kept in the wizard (not auto-saved when the step opens). On Save they are written to the JDs the
    API generates, only where the PM entered a wage and the JD has none.
  - Next is blocked on this step until each needed JD has a wage, and a location unless remote. The problem is shown
    inline. "Use or write my own" needs a chosen JD with a wage.
  - Save itself never asks for a field the PM couldn't see.
- **(owner, D11)** The open-slot edge-case field reads "Edge case this task tests" everywhere, with the owner's help text (`EDGE_CASE_LABEL` and `EDGE_CASE_HELP` in `packages/shared/src/forge.ts`).
- **(owner, D12)** **Save is always visible.** The authoring forms (sections form, generic task page, KYC workbench)
  have a sticky action bar at the bottom with Save. Save is the autosave's flush: it never submits and never runs
  Submit's checks. The bar shows "Saving…", "Saved at HH:MM" or "Couldn't save, try again", and the button becomes
  Try again. Beside Save is "Check and submit", which goes to the last section. Autosave is unchanged. The bar is
  hidden on read-only tasks and in print.
- **(owner, D13)** **Help is a floating mascot: "Ember", our own ADI Forge character.** It is a friendly flame-like
  forge ember with a face, in the ADI Forge purples with a teal spark, with no anvil (an internal name stays out of sight). It is original, with no terminal face or
  cloud-robot silhouette. It is an inline SVG (64 px) fixed at the bottom right, above the sticky Save bar, so it never
  covers Save, Submit or a field. It has a gentle idle bob (none under `prefers-reduced-motion`) and a "Need help?"
  bubble on hover or focus. `aria-label="Help"` with a focus ring; it is hidden in print and while the drawer is open.
  Clicking it or pressing Enter opens the existing Help drawer. It is on the task and review pages. Screenshots are in
  `docs/design/mascot/`.
- **(chosen by Claude, D13)** Tutorial stays at the top of the page: it opens an inline video card, which would cover
  the form if it floated.

## D2 tutorial videos: plan (15 Nov 2026)

Plan: `docs/plan/PLAN-D2-TUTORIAL-VIDEO.md`. **Built 15 Nov 2026 on the owner's "build all the stuff and start on the video"; no live run and no deploy without the owner's direct yes.**

- **(owner)** AI video with Vertex Veo; a missing video never blocks publish; on publish in staging and production,
  only an Admin "Generate tutorial" button in QA; a per-video and a daily cost cap; an Admin approves before SMEs or
  Reviewers see it; generated once per template version.
- **(chosen by Claude)** **Model and clips:** `veo-3.1-fast-generate-001` (GA), 720p, 16:9, 8 s clips, video only,
  2 clips per chapter, one retry per clip. Veo's own audio is not used.
- **(chosen by Claude)** **Narration** is Cloud Text-to-Speech (one Chirp 3 HD English voice), from a script Gemini
  drafts on Vertex (the existing QA model route). Captions (WebVTT) come from the same script.
- **(chosen by Claude)** **On-screen text is drawn by ffmpeg** from the validated script, never by Veo. Veo prompts ask
  for text-free, logo-free scenes with no real likenesses. Every spoken or shown word goes through `publicText()`
  and a hard check for "Praxis", "Anvil" and "ADI-Labs"; a hit fails the run.
- **(chosen by Claude)** **Synthetic example:** the template's own golden example where it has one, else a
  Gemini-drafted one with invented names. Never task, SME or project data.
- **(chosen by Claude)** **Storage:** a new private `TUTORIAL_BUCKET` (`<project>-tutorials`), objects under
  `tutorials/<lineageId>/<runId>/`. `tutorial_video_url` stores `storage:<key>`; the API serves a 12 h V4 signed URL.
  Veo returns bytes (no `storageUri`), so the Vertex service agent needs no bucket access.
- **(chosen by Claude)** **Caps:** `TUTORIAL_VIDEO_COST_CAP_USD` and `TUTORIAL_VIDEO_DAILY_CAP_USD`, blank = live
  generation refused. Worst-case reservation at request time, daily total per environment (UTC) under an advisory
  lock, a per-call check during the run, and an append-only `TutorialSpend` ledger. Suggested values $40 and $100.
- **(chosen by Claude)** **Cost estimate:** $0.08 per Veo second → about $1.33 per chapter. Every form has 8
  sections, so 9 chapters: ≈ $12 per template (worst case reserved $23.49); all three ≈ $36 once. **(owner)** The
  cost is fine: one video per template version.
- **(chosen by Claude)** **Approval** writes the video to the run's template version and later versions of the
  workflow; older versions keep theirs. Regenerating keeps the approved video until the new one is approved. One
  open run per workflow.
- **(chosen by Claude)** Runs in `praxis-worker` as an outbox handler, with `ffmpeg` added to the API/worker image.
- **(chosen by Claude)** The mock pipeline runs only locally; deployed environments without `TUTORIAL_VIDEO_LIVE`
  say generation is off. `TUTORIAL_VIDEO_LIVE` is refused in tests and local development.
- **(chosen by Claude)** A publish while another version of the workflow has an open run doesn't start a second run
  (refusal audited); the Admin generates when the open one is decided. A run with no progress for 2 hours is closed
  as FAILED on the next request.
- **(chosen by Claude)** A clip refused by Veo's safety filter is retried once with a fixed, safe scene; a second
  failure fails the run. Billed calls are recorded before they are made (conservative).
- **(chosen by Claude)** Reject keeps the files (for the audit trail); only Approve changes the template.
- **(chosen by Claude)** The tutorials bucket has CORS for the console and candidate origins, so the captions track
  loads from the signed address.

## Suggested text per field and the rubric table (owner, 15 Nov 2026)
Design: `docs/design/SUGGESTED-TEXT-AND-RUBRIC-TABLE.md`, mockup `docs/design/mockups/suggested-text-and-rubric-table.html`.
The owner accepted all seven recommendations:
1. **(owner)** New human-authorship terms (new `AUTHORSHIP_VERSION`): the author wrote the task or read, changed where
   needed and accepted every suggested text, and it describes how the work is really done. Each field records where its
   text came from (written by the author, suggestion used as is, suggestion edited) with the suggestion version.
   `PRIOR_AI_DRAFT` is replaced by the Submit check "every section confirmed after its last change".
2. **(owner)** Provenance stays in ADI Forge (audit log and reviewer view). The RL Gym export contract is unchanged;
   RL Gym is asked whether it wants an optional per-field flag in a later contract version.
3. **(owner)** Consent is one confirmation per section (cleared when anything in it changes) plus the final declaration;
   each use of a suggestion is audited per field.
4. **(owner)** "Use all suggestions in this section" is kept; section confirmation is still required and the reviewer
   sees the counts. A human Reviewer still accepts or rejects the task.
5. **(owner)** Suggestions use the Gemini model QA already uses for the SME profile chat, behind
   `FIELD_SUGGESTIONS_ENABLED`, mocked in tests. Inputs: template, task slot, the project's published rules and the
   author's own text only, never case snapshots. Agent-brief fields pass the answer-leak and real-data checks first.
6. **(owner)** Every field in both templates (KYC v6/v7, Marketing VEYRA) gets suggestions. S4 policy identities and
   S7 IDs, weights and evaluators stay filled from the template or project.
7. **(owner)** The rubric table is the default S7 view for both templates; Edit opens the existing criterion editor.
   It includes D14 (only blockers shown in red at the top; recommendations collapsed) and D16 (a non-template
   criterion can always be removed; adding one is not offered with a fixed set).
- **(chosen by Claude, build)** Behind `FIELD_SUGGESTIONS_ENABLED` (off by default; on in QA deploys via
  `QA_FIELD_SUGGESTIONS`). Model: `FIELD_SUGGESTIONS_MODEL`, else `PROFILE_MODEL`, else `AUTHORING_MODEL`; the mock
  (template examples) without Vertex. Suggestions are kept per section so a reload never calls the model again; "Suggest
  another" asks for one field. Provenance is derived, never claimed: the hash of the suggestion taken is stored, and the
  saved value is compared with it. A section confirmation stores the digest of the section's saved content.
- **(chosen by Claude, build)** The task's case selector (set by the slot) gets no suggestion and is not counted as
  anyone's writing. S8 counts as a section to confirm (its Sources field is the author's).
- **(chosen by Claude, build)** With the flag on, the conversation review's `PRIOR_AI_DRAFT` block is replaced by
  `SECTIONS_NOT_CONFIRMED`; with it off the earlier rule stands. The authorship terms version is now `human-review/2`,
  so authors of in-progress conversational tasks accept the new terms once.
- **(chosen by Claude, build)** Rubric table: criterion "blocks Submit" = not in a fixed template set, empty name,
  missing required score text, weights not totalling 100 (or a group not totalling its weight), no critical criterion.
  Everything else (source links, applicability, coverage gaps, duplicates) is "Recommended, not required", collapsed.
  The earlier card list stays available as "One card per criterion".

## D18: a task that fails validation goes back to its author, at approval and at export (16 Nov 2026)

Owner (QA defect D18): "If validation fails even if its approved then we need make the task needed for re work. So
that the Author has to rework."

- **(owner)** Every approval re-runs the task's checks first: the one-step accept (Reviews screen and Tasks tab), the
  Reviewer's pass (console Expert and candidate-app Reviewer) and the PM's final approval. Any blocking failure stops
  the approval and moves the task to Rework; warnings never block. The same re-check runs before an RL Gym export; a
  task that fails there goes to Rework instead of being exported.
- **(owner)** The append-only dataset is never edited: a task whose approved record fails at export goes back to
  Rework as a new revision, its record stays, and the record of its next approval is the one exported.
- **(chosen by Claude, build)** What is re-run: the submit checks (coverage and case selector, profile, bound rules,
  RL Gym spec, rubric checks when they ran at submission) on the authored content, the executable contract checks, and
  the per-task export checks: the contract compile of a profile-driven task and, for a template with an RL Gym joint
  spec, the generic package entry. Contract compile blockers are shown as warnings, not blockers: the earlier owner
  decision that a blocked compile never blocks the task (golden KYC, `MISSING_BINDING`) stands. Not re-run: checks that attest what the author did at submission (consent,
  authorship declaration, conversation review, field-suggestion section confirmations), and package problems the author
  cannot fix in the task (template not joint or not published, form version or private-field exposure); those stay in
  the export report as before. The optional check families follow what ran at submission (`checks.options`, inferred
  for tasks submitted before this change).
- **(chosen by Claude, build)** A blocked approval is a REWORK `TaskReview` by the person whose approval or export
  triggered it, with each failing check as a comment under its section (the author's form already places comments by
  section) and the notes "Approval blocked …" / "Export blocked …". The task stores the re-run checks; the audit event
  is `task.rework_validation_failed` (trigger, version, failing check IDs, and on export the kept record ID); the export
  also writes `project.export_blocked`. The move happens only from SUBMITTED (approval) or ACCEPTED (export) at the
  revision read, so a retry changes nothing; the request's Idempotency-Key replays the same answer.
- **(chosen by Claude, build)** The Reviewer's request is answered 422 `APPROVAL_BLOCKED` with the reasons in the
  message and `details.checks`, but the move to Rework is committed (it is the decision's outcome, not a failed
  request). The export answers 422 `EXPORT_BLOCKED_REWORK` with the tasks sent back; no export run is written, and the
  project can export again once those tasks are approved. The earlier `CONTRACT_INVALID` refusal on accept is now part
  of this re-check (Rework, not a bare refusal).
- **(chosen by Claude, build)** An earning recorded at the first approval is not reversed (earnings are one per task;
  reversal stays a person's decision in the ledger). A project already marked complete keeps its status; its export
  waits for the reworked tasks.

## D19 and D20: SME places and the platform pool on the Assign screen (16 Nov 2026)

- **(owner)** The PM can put one SME on each task: Required workers is never lower than the task count, can be raised
  from the project, and a full screen says why. The Assign list includes every available person in the platform pool
  who matches the project's criteria, not only this project's Sourcing profiles.
- **(chosen by Claude, build)** Required workers is raised to the number of expert task rows at submit and whenever the
  task rows are checked (the Assign screen, Resource assignments, the Tasks tab, and before each assignment), audited
  as `project.required_workers_raised`. This fixes existing projects such as QA f7f3cfae with no manual data step. A
  null Required workers still means no limit. The SME-place check also uses the higher of the two, so a stale value
  never blocks.
- **(chosen by Claude, build)** The change control is on the Assign screen (Required workers field and Save), for PMs on
  their own projects and Admins: `POST /projects/:id/required-workers`, never below the task count or the SMEs already
  assigned (422 `REQUIRED_WORKERS_TOO_LOW`), only on new or active projects. Audited as
  `project.required_workers_changed`; the same value again is audited as `project.required_workers_unchanged`.
- **(chosen by Claude, build)** The platform pool is everyone in the client with a candidate record (onboarding or an
  earlier assignment), an active account and a contact email. Criteria: the project's `country` filter, its minimum
  `domain_experience_years`, and the project's JD skills (the template's required skills). Skill evidence is the
  person's listed skills and specialties plus the assessment answers on any of their Sourcing profiles. A value the
  person has not stated is shown as "not stated" and does not exclude them; a stated value that misses a required
  filter, or skill evidence with none of the skills, does. Best match first. Nothing is decided by AI: the PM picks.
- **(chosen by Claude, build)** Unavailable and left out: at their `concurrentProjectLimit` (open projects elsewhere,
  counting a place from the earlier flow or a PM assignment), or already on this project in any role or with a
  Sourcing profile here (that person is listed once, as a Sourcing profile). The concurrent-project limit applies to
  pool people only; this project's Sourcing profiles are listed as before.
- **(chosen by Claude, build)** A pool person can be assigned as SME, or as Reviewer on the Reviewer route. The request
  is `POST /projects/:id/assignments/direct` with `candidateId` and `role` instead of `sourcedPersonId`. It creates
  their Sourcing profile on the project (linked to their account, `submittedBy` the PM, audited as
  `sourcing.person_added` with `fromPool: true`, no names or emails), re-checks availability and criteria (409
  `NOT_AVAILABLE`), then assigns as before: one role per project, never their own task, choosing the task is required.


## D26 and D28: export of evaluator-graded tasks, complete Marketing criteria (17 Nov 2026)

- **(owner, 17 Nov)** Fix D26 and D28. Evaluator-graded templates validate and export on their own path; no author or
  PM sees a blocker they cannot fix in the UI; Marketing criteria arrive complete from the template.
- **(chosen by Claude, from the docs)** **D26 path.** A form with `contract.outputsFrom: "template_execution"` (KYC v7
  `golden-kyc-application-type-v1`, Marketing `veyra-hush-one-launch-v1`) has no per-task output field. Its criteria
  are graded by the template's evaluators (`execution.evaluators[]`, `run_evidence`), and its tasks reach RL Gym in the
  generic package (`praxis.authored-task-export.v1`, four confirmations). The per-task bound contract
  (`praxis.anvil.task.v1`) does not apply to it, and the owner's 11 Nov decision forbids turning evaluator-graded
  checks into agent-output bindings, so no binding is supplied or invented:
  - submission no longer compiles a bound contract for such a form (no "Name the output field…" status stored);
  - a stored status from before the fix is never shown (author task page, review page);
  - project validation and export check such a record as its generic package entry (`taskPackageProblem`, the same
    checks the package builder runs), whatever compile blockers its stored checks still hold. The export file line
    names its `exportContract`; `anvilExport` stays null (there is no per-record envelope on this path).
- **(chosen by Claude)** **Verdicts on the generic path follow the gated validator.** No problem → valid (Praxis's
  pre-check). A problem the author can fix in the task (the D18 list, now shared as `AUTHOR_FIXABLE_PACKAGE`) → needs
  fix. Any other package problem (form, publication, private exposure, size) is the template's or RL Gym's → not
  validated, with the reason. Nothing is reported as a task repair the author cannot make.
- **Open (owner / RL Gym), found while fixing D26.** The published Marketing form's S4 policy citations do not declare
  the sub-fields ADI Forge keeps from agents (`appliesTo`, `rationale`) as private, so RL Gym's public view would differ
  from the agent view and the package refuses the task (`GENERIC_PRIVATE_EXPOSURE`, four confirmations). Marketing
  tasks therefore show "not validated" until a new Marketing template version declares those item fields private. That
  is a form (template hash) change on RL Gym's proposal; not changed here.
- **(chosen by Claude)** **D28 Marketing defaults** (Authoring defaults file, template data unchanged):
  - Levels 3 and 1 are the 0-4 scale's in-between levels and say so, quoting the neighbouring levels' own text
    ("Between Level 4 and Level 2: better than "…", but short of "…""). Nothing new is assessed.
  - When it applies: "Required throughout this workflow." (one reusable task; every criterion is scored on every run),
    used only when the task itself gives none.
  - Derived from: the template rubric criterion ("Template rubric · A1 Relevance"), used only when no task source
    links to the criterion. KYC defaults name no source, so KYC links are unchanged.
  - E3 Readiness arrives critical, with its whole-task failure condition from CR-05. The golden example also marks G2
    critical; the owner asked for E3 only, so G2 stays as before.
  - A criterion still exactly as the D22 defaults filled it (no author change) takes the new defaults when the task is
    opened; once filled, an author's change (for example unticking E3) is kept. Stored suggestions from before the fix
    show the template's applicability, condition and link until the author edits them.

## Marketing form v2: S4 citation visibility declared for RL Gym (17 Nov 2026)

- **(owner, 17 Nov, via the DevOps session)** "ok, do the new Marketing template version too", for isolated RL Gym
  testing while RL Gym is not integrated. Closes the Open item of D26 above (`GENERIC_PRIVATE_EXPOSURE`).
- **(chosen by Claude, from the docs)** **How the visibility is declared.** The four confirmations (still incompatible,
  item 2) record that RL Gym's projection copies whole items of a field without `itemFields`, and that a form can avoid
  the exposure by declaring the citation's `itemFields` with the private ones marked. ADI Forge's mirror of that
  projection (`actorProjection`, verified against RL Gym's fixture) applies declared `itemFields` whatever the field
  type. The documented example names a `repeated_array`; ADI Forge keeps the type `policy_citation` instead, because the
  rule picker, the bound-versions check, D21 source ticks and the policy role all key on it. So:
  - a `policy_citation` field may now declare `itemFields`, as **visibility metadata for RL Gym only**. ADI Forge's
    authoring, checks and agent view keep using the built-in citation sub-fields;
  - a declaration may name only built-in sub-fields with their built-in type, must declare every agent-visible one
    (rule ID, version, locator, quotation) as agent-visible, and never makes a private one visible;
  - **to confirm with RL Gym at integration:** that its projection applies `itemFields` on a `policy_citation` field as
    on a `repeated_array`. Until then this is ADI Forge's documented reading, checked only by ADI Forge's mirror.
- **(chosen by Claude)** **Form `veyra-hush-one-launch-v2`** = v1 plus the S4 declaration (rule ID, version, locator,
  quotation visible; applies-to, rationale, exception private). The binding sub-fields and the hard-failure flag are
  not declared, so RL Gym drops them, as ADI Forge does. Same fields, rubric defaults (D28), starting workflow and
  agent view as v1. A new form ID because form IDs are never reused.
- **(chosen by Claude)** **How QA gets it.** RL Gym starts template changes, but cannot send proposals to QA yet. The job
  `marketing-form-v2 <v1 templateId> --requested-by <admin email> [--apply]` builds the next version from the
  published v1: RL Gym's parts (template key, requirement, execution, skills) and the template block verbatim, only
  the form replaced, worked examples re-pointed to v2. It runs the exact proposal checks and creates a **DRAFT**
  through the same path as a proposal (`storePack`), audited as `template.form_revised` (actor SYSTEM, with the
  requesting Admin). Dry run by default. A Praxis Admin publishes the draft in the console. No migration, no seed.
  When RL Gym integrates it should adopt this form (or propose its own) for its Marketing template.
- **(chosen by Claude)** **The approved v1 task (project 9b9092cf, task a664416f) is not made exportable by v2.** Its
  `ApprovedTaskRecord` names template v1 and form v1, and the package is built from the record's own template version,
  so it stays "not validated". Options considered:
  - *Re-pin the project or task to v2:* rejected. A project cannot change template version, and the record would still
    name v1 (changing it would break append-only); a v2 form against a v1-authored record is `GENERIC_FORM_MISMATCH`.
  - *Export-time visibility override from the newer version:* rejected. The package would send form v2's hash for a
    task authored on v1: a statement RL Gym never agreed to, i.e. invented cross-version behaviour.
  - ***Re-author on v2 (chosen):*** a new Marketing project on the published v2 (target 1); the SME authors the task
    (they may reuse their v1 text: the fields are identical) and people review and approve it as usual. The v1 record
    stays as it is, append-only. Nothing is decided by AI and RL Gym sees one consistent form.

## D31: field suggestions time out on large sections (18 Nov 2026)

QA (Marketing, VEYRA Hush One v2, S2): `POST /me/tasks/:id/suggestions` often failed and the box said "Could not reach
the service". Two causes: the model call ran inside the command's database transaction (15 s limit, so a slower answer
was a Prisma P2028 500), and one model call for up to 30 fields with a 45 s limit outlived the candidate app's 30 s
proxy limit.

- **(chosen by Claude)** **Model call outside the transaction.** New `runCandidateCommandPrepared`: after the
  idempotency check (so a replay never calls the model again) and before the transaction, a read-only `prepare` step
  runs the same task checks on a plain read and calls the model. The transaction then locks the row, checks again
  (owner, editable, still on the work), merges into the latest suggestion state, saves and writes the audit event, as
  before. Authorised, idempotent and audited exactly as today.
- **(chosen by Claude)** **Small parallel batches.** A section's fields (still at most 30) go to the model in batches
  of 8, all at once, each with a 22 s limit, an 8,000-token output cap and short thinking (`quick`, as the policy rule
  suggestions do). Simplest change that keeps the request inside 30 s whatever the section size; no queue or polling.
  A batch that fails or is slow only leaves its own fields without a suggestion; the request fails only when no batch
  answered.
- **(chosen by Claude)** **A clear timeout.** A model timeout is `503 SUGGESTIONS_TIMEOUT` "The suggestion took too
  long. Try again." (other failures stay `SUGGESTIONS_UNAVAILABLE`). The web and candidate proxies now answer a 30 s
  timeout with `504 UPSTREAM_TIMEOUT` instead of "Could not reach the service"; the suggestion box shows the same
  "took too long" message for both. The AI still only suggests: nothing is filled in or confirmed for the author.

## KYC v8: successor of the published v7, successor task revisions, offline export (18 Nov 2026)

RL Gym asked (18 Nov) for a KYC v8 successor of the published v7 with complete policy bindings, and reviewed the
offline candidate package. Its findings: v8 must really be published, `TP_FORM_ID_TAKEN` resolved through a successor
or version path, the four successor revisions really created with review provenance, and the export must be the real
import ZIP. The owner (Product Owner and policy owner) approved a one-time migration exception (APR-01) and every policy
decision (APR-02 to APR-06, APR-09). Code: `apps/api/src/jobs/kyc-v8-successor.ts`, `authored-export.ts`,
`kyc-v8-readback.ts`; inputs embedded in `apps/api/src/jobs/kyc-v8/`.

- **(chosen by Claude)** **TS-24: a successor version keeps an identical form's ID.** A new version of an existing
  workflow (proposal, validate, the Marketing and KYC jobs) may reuse a form ID when its form has the same RFC 8785
  SHA-256 as the form registered under that ID, for the same workflow and client, and a PUBLISHED version of that client
  uses it. The registered form row is reused (audited `template_profile.reused`); no second row is written. A changed
  form, an unpublished one, another workflow's or a built-in form is still `TP_FORM_ID_TAKEN`. Console pack uploads
  keep the old rule. v7 is never edited.
- **(chosen by Claude)** **Inputs embedded, not uploaded.** The v8 spec from the offline package (rev 2, JCS SHA-256
  `8449adb0…`), the four successor candidates, ID map, approvals, change report and the official text of
  31 CFR 1020.220 (eCFR as of 12 Nov 2026, SHA-256 `07069b75…`, public domain) are files in the job directory, so the
  Cloud Run job needs no upload. The job checks every identity it relies on (template ID, version, predecessor hash,
  anvil key, record and task IDs, content hashes) and refuses on any difference.
- **(owner, 18 Nov, via the DevOps session)** **Package rev 2 replaces the hash RL Gym reviewed.** Rev 1 (`fb9a4aa7…`)
  carried stale labels in `requirement.policy_bindings` (applicability `pending`, rule map `draft`). Rev 2 says
  applicability decided 20 of 20 (APR-03a, APR-03) and the rule map approved (APR-04), so v8 hashes to `8449adb0…`.
  Publishing v8 in QA is the decision now; RL Gym asked for every hash to be recomputed at publication. Rev 2 also
  records APR-11 (the policy owner's assessment: the S4 change has no impact on required decision, outcome or business
  meaning) and APR-12 (the owner's approval to create v8 and the successors in QA).
- **(chosen by Claude)** **Three phases, a person between each.** `kyc-v8-successor template` creates the v8 DRAFT
  (the exact spec hash is verified after creation, else rolled back) → an Admin publishes v8 in the console →
  `kyc-v8-successor project` creates the v8 project → an Admin reviews the rules and publishes the rule set →
  `kyc-v8-successor tasks` creates the successor revisions as submitted work → an Admin approves each in the console.
  Every phase: dry run by default, `--apply`, `--requested-by <active Admin>`, idempotent, audited (actor SYSTEM
  `kyc-v8-successor`, with the requesting Admin's user ID).
- **(chosen by Claude)** **How S4 binds the official text: the native policy library.** Today S4 references are checked
  against the project policy library (`policy.library-reference`: document ID as `ruleId`, `rsN.dM` version,
  `project rule set vN` locator and the document version's SHA-256; a warning) and the export accepts any S4 the form
  allows. The candidate's `ruleId: us-31-cfr-1020.220` would fail that check, and its extra `bankPolicyDocument` field is
  not a field of the (unchanged) form. So the v8 project holds the official text as a project policy document (the
  exact bytes, so its SHA-256 is `07069b75…`), and the successor's S4 `statePolicies` lists two library references:
  the official text first, then the bank policy document the v7 task cited (same SHA-256 `a5c0aa…` as v7, its new
  document ID in the v8 project). Same hashes as the candidate; identities are the project's own; private notes kept.
- **(chosen by Claude)** **Rules are re-reviewed, never carried as reviewed.** Projects are isolated, so the v7
  project's published rules are copied to the v8 project as DRAFT rules on byte-identical copies of their documents.
  The three rules the policy owner mapped to the regulation (APR-04: R-COLLECT-CUSTOMER-NAME → (a)(2)(i)(A)(1),
  R-COLLECT-ADDRESS → (A)(3), R-CONFIRM-PENDING-TIN-APPLICATION → (B)) also cite a verbatim passage of the official
  text. A person reviews them and publishes the rule set; the successor tasks wait for that.
- **(chosen by Claude)** **The v8 project mirrors the v7 project with two differences.** Same owner, JDs, dates, target,
  per-task cap and demographic filters; one task per application type. The review route is SME → PM/Admin (the console
  approval is the human decision RL Gym asked for; the original Reviewer's pass is lineage), and no authoring experience
  is set (nobody authors in this project).
- **(chosen by Claude)** **Successor revisions arrive as submitted work, never as approvals.** Sections S1–S3 and S5–S8
  are taken from the approved v7 record and must equal the candidate's verbatim (else refused); only S4 changes. The
  task is assigned to the original SME's candidate record (their content), status SUBMITTED, with one submission,
  a frozen policy snapshot and the input field `successorOf`: predecessor record, task, project, template version and
  content hash, original SME (candidate and SME user IDs) and reviewer IDs and times, carried and changed sections, the
  approvals APR-01, APR-04, APR-05, APR-11 and APR-12 by reference (the job refuses if any is missing from the approval
  records), and the candidate file's hash. The checks an approval re-runs (D18, author
  attestations excepted: those belong to the predecessor's submission) must pass before anything is written. The job
  never writes an `ApprovedTaskRecord` and never extends an old approval: a person approves each revision in the
  console, which writes the record with their user ID, and that record's opaque review receipt is what the export
  carries. The change report's "decision/outcome impact: not assessed" entries are resolved by APR-11 (no impact;
  citation source changed only); the console approval is still the decision on each complete revision.
- **(chosen by Claude)** **TS-17 offline export: `authored-export <projectId> [--apply] [--out <dir>]`.** Builds the
  project's current approved tasks with the same `buildGenericPackages` as the online export (root
  `praxis-export.json`, declared form, actor and private files, exact template and record references,
  `execution {location: anvil_only, paid_calls: false}`), then checks every ZIP against RL Gym's archive bounds (1 MiB
  compressed, 30 MiB expanded, 10 MiB per file, 1200 entries, safe unique paths, STORE or DEFLATE, no encryption) and
  against its own manifest (every declared file present with its JCS SHA-256, nothing undeclared). Writes to a
  directory (never overwriting) or to object storage under `exports/offline/<projectId>/`. Never calls RL Gym.
- **(chosen by Claude)** **Readback: `kyc-v8-readback`.** Read-only JSON for the DevOps publication and approval
  records: v7 and v8 IDs, status, publication time, template and part hashes, form ID; the v8 project's policy
  documents and rule sets; for each successor its predecessor mapping, submissions, reviews and approved records
  (record ID, sequence, content and previous hash, receipt reference) and audit events, with actor user IDs and roles
  only (no names or e-mails).

## KYC v8 tool-binding correction and the declared-tool check (20 Nov 2026)

RL Gym's importer refused 9 `S5.steps[].tool` values of 3 approved v8 tasks that v8's `execution.tools` does not
declare (`PX_TOOL_CALL_MISSING`; the adult-joint task passed). The v8 form's step `tool` is free optional text and
nothing checked it. The owner (Product Owner) decided in chat (APR-13a-d): 7 exact rebindings; the 2 pending-TIN steps
left blank with capability gap CG-01 (no TIN capability in v8; a Template Studio request); v8 unchanged; originals
untouched; the owner approves each revision in the console; a recurrence check. Code:
`apps/api/src/jobs/kyc-v8-tool-binding.ts`, `apps/api/src/anvil/tool-binding.ts`, `authored-export.ts`.

- **(owner, 20 Nov)** **APR-13a-d** as above. The exact pointers, old and new values are embedded in the job
  (`KYC_V8_TOOL_BINDING`), with a semantic justification per change.
- **(chosen by Claude)** **The revision path is the existing one for an approved task (D18).** An approved task may
  leave Accepted (or Rework) as a new submitted version; its approved record stays (append-only) and is not exported
  while the task awaits review; the record written by the next console approval replaces it in exports. The job
  `kyc-v8-tool-binding --requested-by <active Admin> [--apply]` submits the 3 revisions this way (a new
  `TaskSubmission`, the slot back to in progress, audit `task.tool_binding_revision_submitted`). The new record is a
  later record of the same task (`supersedesId` stays null, as for every re-approval); the lineage is in the task
  input `toolBindingCorrection` (predecessor record ID, content hash and asset hashes, each pointer's old and new value
  and justification, APR-13a-c in the v8 job's approval shape, CG-01, RL Gym's request), so the new record carries it.
  The job never writes an `ApprovedTaskRecord`.
- **(chosen by Claude)** **The job refuses, writing nothing, on any difference:** the requester is not an active Admin;
  the template version is not the published one with sha256 `8449adb0…`; the predecessor is not the task's latest
  approved record (superseded or a later record); the task is not Accepted/Rework or its content differs from that
  record; a pointer is not an S5 step tool, or its value is not the expected old value; a new tool is not declared; a
  blank lacks its capability gap; an approval is missing; or the corrected task fails the checks its approval re-runs.
  Putting the old values back must give the approved bytes exactly. A task already carrying the same correction is
  reported (`already_submitted`, with the approval's record once it exists) and not touched.
- **(chosen by Claude)** **APR-13d: the declared-tool check is a package check (`GENERIC_TOOL_UNDECLARED`).** For any
  template version whose execution part declares `tools`, every non-blank `S5.steps[].tool` must be exactly one of
  their IDs (case and spaces count; blank or absent is allowed; templates without `execution.tools` are not checked).
  It is author-fixable, so the console approval and the live export send a failing task to Rework with the message
  under S5 (D18), and both export paths leave it out. The offline `authored-export` refuses to write anything when an
  approved task fails it (or would expose private fields), instead of exporting the rest.
- **(chosen by Claude)** **Offline export: conformance checks and change records.** Before writing, each ZIP is also
  checked on its own bytes: declared tools per task, actor.json exactly the public projection of the private reference
  with no private, criterion or unknown field, private assets under `private/` (plus the existing manifest hash and
  archive checks). Each part with a corrected task gets `<packageId>.change-record.json` next to the ZIP
  (`adi-forge.tool-binding-change-record.v1`): predecessor and successor record IDs and content hashes, actor and
  reference hashes before and after, each pointer's old and new value and justification, approvals and capability gaps.
- **(chosen by Claude)** The PR #99 test fixture now binds the embedded v8 candidates' tools as APR-13a/b did, since
  approval refuses the original values.

## KYC v8 pending-TIN exclusion (APR-14, 21 Nov 2026)

RL Gym has no TIN capability (CG-01), so after APR-13 the Teen joint and Custodial tasks kept a pending-TIN step with
a blank tool. The owner (Product Owner) decided in chat (APR-14): remove pending-TIN verification from those 2 tasks
entirely (S5 step 3 and every dependent instruction, output, rubric, reference and failure-handling text); no
substitute tool; no claim that TIN was verified; record the limitation; v8 unchanged (its contract does not require
TIN); originals append-only; the owner approves each revision in the console. Code:
`apps/api/src/jobs/kyc-v8-tin-exclusion.ts`, `authored-export.ts`.

- **(owner, 21 Nov)** **APR-14** as above, with the field-by-field change list (shared notes
  `kyc-v8-tin-exclusion-changes.md`) embedded in the job (`KYC_V8_TIN_EXCLUSION`) as exact find/replace edits. The
  limitation sentence is appended verbatim to S1.scope and S8.reviewerNotes: "Pending-TIN verification is excluded
  from this benchmark; results do not establish TIN verification or complete regulatory compliance."
- **(chosen by Claude)** **Same revision path as APR-13 (D18).** `kyc-v8-tin-exclusion --requested-by <active Admin>
  [--apply]` moves each task from Accepted (or Rework) to Submitted with an optimistic update, a new `TaskSubmission`,
  the slot back to in progress, audit `task.tin_exclusion_revision_submitted` (actor SYSTEM); it never writes an
  `ApprovedTaskRecord`. Lineage goes in task input `tinExclusion` (`adi-forge.tin-exclusion-revision.v1`); the APR-13
  `toolBindingCorrection` lineage is kept as history. Re-runs report `already_submitted` and, once approved,
  `successorRecordId`.
- **(chosen by Claude)** **Guards.** Each edit's old text must occur exactly once in the current value; the removed
  step must be S5 step index 2 with `tool: ""` citing R-CONFIRM-PENDING-TIN-APPLICATION; S3.tools, S4 and S7.criteria
  may not be listed; the predecessor must be the task's latest record and carry the APR-13 lineage; afterwards the rule
  must no longer be cited anywhere in the task; reverting the edits and re-inserting the step must give the approved
  bytes exactly. Any failure refuses (exit 3) and writes nothing. The unchanged tasks (Individual `7b588c33…`, matched by
  ID prefix as the change list gives it, and Adult joint `a7bd89e2…`) must be accepted on that latest record.
- **(chosen by Claude)** **Change record: a sibling schema `adi-forge.task-change-record.v1`**, written as
  `<packageId>.task-change-record.json` next to the ZIP, rather than a new version of the tool-binding record: APR-14
  edits whole text fields and removes a step, which the pointer/old/new-tool shape of APR-13 does not describe. It lists
  the decision (APR-14, limitation, CG-01); per revised task the predecessor and successor record IDs, content hashes and
  actor/reference hashes, every change (`replace` with pointer, successor pointer if moved, whole old and new value; or
  `remove` with the removed step), and both records' approval receipts (approver user ID and roles, time, record ID,
  receipt ref); and the package's other tasks as `unchanged`. The tool-binding change record skips records carrying
  `tinExclusion`, so in the 4-task export it covers only Individual (still the APR-13 revision). The APR-13d
  declared-tool and actor/private conformance checks are unchanged and run on the same ZIP.

### Batch A: environments and grading from first principles (20 Nov 2026)

Source: docs/reviews/CODE-REVIEW-2026-11-20.md (E0, E1, I4, I5, I6, I7, I10). Owner asked for Batch A.

- **(chosen by Claude)** **Production uses the real Meta-Compiler implementations.** `resolveDeps()` now defaults to the
  shared `generateArtifacts`, `studioSteps`, `studioAnswerProblems` and `harbor/bundle.ts buildBundle`; the TEMPORARY
  placeholders (verifiers `assert True`, no reward file, unchecked dropzone paths, 100-byte tar names) are deleted, not
  kept as a fallback. API and worker refuse to start when a real runner (docker/job) is paired with substituted deps.
  The verification payload is the shared `defaultStudioAnswers` (one definition for the API, CI e2e and catalog proof).
- **(chosen by Claude)** **The studio's "Task title" is a built-in control, not a custom field.** The shared validator
  rejected `fields.title` as unknown (masked by the placeholders); it now accepts it as text of at most 200 characters.
  The stored task JSON is read from the committed bundle's own `task.json` (S4-08), not regenerated.
- **(chosen by Claude)** **One grading path.** The local DockerRunner runs the image's own `grade.py` (new local mode:
  `PRAXIS_BUNDLE_FILE`, result on stdout) instead of an inline script, with `--network=none`, read-only root, and only
  CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID. The sandbox job (signed URLs) always requires its own network namespace;
  `HARBOR_REQUIRE_NETNS=0` is honoured only in local mode, so an execution override cannot weaken the job. The
  unworkable user-namespace fallback is removed. Resetting the task home between phases now fails closed.
- **(chosen by Claude)** **Grading image releases with the worker.** `release.yml` switches `praxis-harbor-verify` in
  the same step as the worker; `production-agent.yml` promotes staging's grading image with it. QA has no grading job,
  so a QA promotion keeps production's current grader and says so in the run summary (not blocked: the grader's
  interface — args, env, result JSON — is stable). Promotion deploys `repo@sha256` digests, never tags.
- **(chosen by Claude)** **Rollback restores what was recorded, only for what changed.** Both workflows record
  production's serving revisions and job images before changing anything (`infra/deploy/cloud-run-state.sh`, tested in
  CI with a fake gcloud) and on failure restore exactly that: job images after a failed migration, traffic only once
  the canary started, worker and grading job only once switched. Replaces "second-newest revision".
- **OPEN (owner + RL Gym)** **Graded evidence the agent can write.** Verifiers score from
  `var/lib/harbor/env_state.json`, which the MCP mock writes while running as the agent, so an agent can also rewrite
  it. Making it tamper-proof needs the agent runtime (RL Gym) to run `environment/mcp_mock.py` as a separate user that
  owns the state file, with the agent reaching it only over loopback or a pipe (PRD: "internal loopback MCP server").
  That is RL Gym's runtime contract, so it is not changed here (CLAUDE.md rules 4 and 7). Praxis's own grading only
  runs the null agent and the oracle, which are trusted.

## New RL Gym, part 1: authored task packages by hash (22 Nov 2026)

Design: `docs/design/FORGE-RLGYM-V2-DESIGN.md` (PR #104). Contract read from the new RL Gym's build
(`ADI-Anvil/.claude/worktrees/rlgym-v2-8919f6`: `rlgym/integrations.py` `forge_package`, `rlgym/projects/service.py`
import, `services/stubs/forge_stub.py`), read only, with the owner's OK for that one read.

- **(owner, 22 Nov)** Part 1 first; the author experience, including AI assist on Authoring and Policy, is unchanged.
- **(from the RL Gym build)** RL Gym calls `GET /api/v1/packages/{package_sha256}` with `Authorization: Bearer
  RLGYM_ANVIL_KEY` (Forge's existing `ANVIL` key kind), stores the package's top-level `actor` and `private` objects
  separately, and refuses a package whose SHA-256 over sorted-key compact JSON differs from `package_sha256`.
- **(chosen by Claude)** **Package content `praxis.authored-task-package.v1`:** `schema`, `task_id` (the Forge task
  ID), `revision`, `revision_id` (the approved record), `template` {id, version, sha256}, `form` {profile_id, version,
  sha256}, `agent_mode`, `content_classification: synthetic`, `review` {status, revision_id, receipt_ref}, `actor` (the
  same public projection as the ZIP's `actor.json`) and `private` (the same grader-only reference as `reference.json`).
  The same checks as the ZIP export apply, so a task the export cannot package has no package. Stored as RFC 8785
  bytes; for strings and integers that equals RL Gym's sorted-key compact JSON, so both hashes agree (tested).
- **(chosen by Claude)** **Revision** = the record's position among the task's approved records (1, 2, ...).
- **(chosen by Claude)** **Written when a record is appended** (`appendRecord`, the one path every approval and
  correction job uses), and idempotently again before an export (part 2), so older records get theirs. Building a
  package never fails an approval: a problem simply leaves no package, reported at export as today.
- **(chosen by Claude)** **Table `AuthoredTaskPackage`**, key (client, hash), one package per record, append-only by
  trigger and revoked UPDATE/DELETE. The route reads only the calling key's client. Unknown or malformed hash: 404.
- **(RL Gym chat, 22 Nov, relayed by the owner)** Answers to Forge's four questions:
  - `package_ref` = `forge://packages/<package_sha256>`. RL Gym never follows it; it always fetches by hash from its
    configured ADI Forge URL. RL Gym will accept `forge://` refs whose sha equals `package_sha256` (RL Gym change,
    needed before part 2 works end to end).
  - RL Gym requires the `actor` and `private` objects and reads no other top-level field. Inside them it reads
    optional `actor.tools` (allowed operation IDs; absent = every declared operation), optional `actor.assignment`
    (prompt text; RL Gym will build the prompt from profile, title and sections instead), and in `private`
    `complexity`/`archetype` (V11+) and `slots`/`extra_state_checks` (SME-valued templates). Reference answers come
    from Studio's registry. Its task page will render Forge's shape generically (RL Gym change).
  - Hash: RL Gym re-serialises with Python's encoder, which differs from RFC 8785 for non-integer numbers; RL Gym will
    hash the raw response body instead (RL Gym change). UUID `task_id` is fine.
- **(chosen by Claude)** `actor.tools` = the template's declared tool IDs (`execution.tools`), only when it declares
  some (an empty list would refuse every call). No `actor.assignment`. `slots`/`extra_state_checks` and
  `complexity`/`archetype` wait for F-12 (not built).
- **(chosen by Claude)** Decimals are **not** refused or turned into text: criterion weights are decimals in real tasks,
  and changing them would change grading. Packages stay exact RFC 8785 bytes; until RL Gym hashes the raw body, a
  package containing a decimal fails RL Gym's parsed-hash check. KYC v8 packages contain none (tested).
- **(chosen by Claude)** The new table is added to `APPEND_ONLY_TABLES` in `jobs/grant-app-role.ts`, so the QA and
  production app role cannot update or delete it. `TutorialSpend` (D2, PR #84) was missing from that list and is added
  too; its trigger already blocked changes.

## Authoring side of Studio edge cases, verifiers, RL Gym export and branding (22 Nov 2026)

Source: adi-labs-design `praxis/AUTHORING-SPEC-EDGE-CASES-VERIFIERS-BRANDING.md` (rev 1.0), `AUTHORING-SNAPSHOT.md`
3.1-3.6, `AUTHORING-LOCAL-SETUP.md`, `CHANGES.md` F-05, F-09-F-12; contracts read from Studio PR #14 (`praxis_wire.py`,
inbox API) and the RL Gym build (`forge_stub.py`, `projects/service.py`, `scoring/service.py`), read only. Local only;
additive: the old export path, the old-flow project page and the author workbench are unchanged.

- **(chosen by Claude, spec 5 q1)** Proposal content sits where the spec proposes: `authoring.edge_cases[]` and
  `authoring.verifiers` (`adi.verifier-blocks.v1`). Studio's builder today sends the blocks as `execution.verifier_blocks`
  (per criterion); Authoring reads that too (display only; its case-reference paths are never shown). Grading data is
  refused with `TP_PRIVATE_GRADING_DATA`: an edge case's recipe, outcome, `reference_answers`, minimums or rule; a
  verifier value from `case_reference`. Edge-case slice tags must be values of S1's `complexity`/`archetype` lists when
  those exist. Unknown authoring keys stay refused (`additionalProperties: false`).
- **(chosen by Claude, spec 5 q2)** A task focuses on **at most one** edge case.
- **(chosen by Claude)** Complexity and Archetype are S1 pick-list fields of the template, so the existing workbench
  shows them; nothing is hard-coded. The focus edge case, expected-result slots and extra state checks are a separate
  **Benchmark** panel on the SME task page (`TaskInstance.benchmark`, server-side like `drafting`), so the workbench,
  its autosave and its AI assist are untouched. The panel is editable only while the task is editable, with its own
  version check.
- **(chosen by Claude)** "Choosing an edge case fills in its archetype and complexity" is applied in the package: the
  edge case's archetype always; its complexity unless S1 has one. The panel says so.
- **(chosen by Claude)** Package private part: `complexity`, `archetype`, `edge_case` and, for `sme` templates,
  `verifiers {slots, extra_state_checks}` (spec 2.4). Keys appear only when set, so other packages keep their bytes.
  The RL Gym reads slice tags from `private` (as built). **Gap for the RL Gym:** its scorer reads slots from
  `private.verifier` (singular) or top-level `private.slots`, and an extra check's `criterion`; the spec says
  `private.verifiers` and has no criterion on an extra check. Authoring follows the spec; the RL Gym needs a one-line
  read change (or the spec changes). Golden KYC (`case_reference`) is unaffected.
- **(chosen by Claude)** The approval gate (required slots, choices, allowed checks) is in `writeApprovedRecord`, the
  one path every approval uses: `422 BENCHMARK_INPUT_INCOMPLETE`. The package is written from the approved input in the
  same transaction.
- **(chosen by Claude)** Export: new routes `GET /projects/:id/rlgym-export` and `POST /projects/:id/rlgym-exports`
  beside the old `/export`, `/exports` and `/validate` (kept: additive). Body `rlgym.project-export.v1`,
  `Idempotency-Key` = `export_sha256`, `package_ref` = `forge://packages/<sha>`. The RL Gym template identity
  (`id`, `version`, `spec_sha256`) comes from the RL Gym's qualification receipt (`rlgym_template_id`,
  `rlgym_template_version`, `spec_sha256`), so a version the RL Gym has not qualified cannot be exported. Each task
  carries `complexity`, `archetype`, `edge_case` (spec 1.6) and the focused edge case is added to
  `case_selector.edge_cases`. Revisions above 1 carry `corrects_revision` and, when a review decision reopened the
  task, `sme_batch_id`. Tasks behind a sent `new_case_kind` need for the project's current template version are held
  ("Waiting for new case kind inb-…"). Export runs are append-only (`RlGymProjectExport`). Code adapted from the
  unfinished part-2 draft in the `forge-rlgym-v2-part2` worktree, without its removal of the old path.
- **(chosen by Claude)** Run reviews: `POST /projects/:id/run-reviews` (ANVIL key) → `202 {forge_batch_ref}`,
  idempotent by `batch_id`; a batch carrying `reference_answers` is refused. Decisions are made by the project's PM,
  Admins and Reviewers (console), sent to the RL Gym **synchronously**; they are recorded (append-only, one per item)
  only when the RL Gym accepts them, so a failed send can simply be retried. `task_correction` moves an accepted task
  to Rework with the rationale as the review note (a TaskReview REWORK), the same states as the existing rework.
- **(chosen by Claude)** SME needs: SMEs raise **Raise an edge case** (four parts) or More data from the task page;
  the PM/Admin merges, rejects (reason shown to the SME) or sends. Sending posts only the contract's fields to Studio's
  `POST /api/v1/inbox-items` (`source: "adi-forge"`, one evidence entry per merged need, `raised_by` an opaque
  `sme-<id prefix>`); Studio's Template ID and version are the RL Gym's names for the release (same qualification
  receipt). Status is read on demand (`GET /api/v1/inbox-items/{id}`); no webhook (spec 5 q4: reading is enough for
  now). `SmeNeed` rows change state (open → merged | sent | rejected) with every change audited; they are not
  append-only.
- **(chosen by Claude)** Settings (proposed names kept): `RLGYM_API_URL`, `RLGYM_WORKSPACE`, `RLGYM_FORGE_CLIENT_KEY`,
  `STUDIO_API_URL`, `STUDIO_INBOX_KEY`. Local Studio does not take a bearer key from services: it trusts headers, so
  `STUDIO_TENANT_ID`, `STUDIO_ACTOR_ID`, `STUDIO_ACTOR_ROLES` (default `service`) are added. Studio's inbox read
  requires a designer or admin role, so with a service principal the status read may be refused; the need then keeps
  its last known state.
- **(chosen by Claude)** Branding: one `BrandLockup` (`product`, `tone`) and `PRODUCT_NAME = 'Authoring'`,
  `FAMILY_NAME = 'ADI Labs Forge'`; titles `<Page> · Authoring · ADI Labs Forge`; navy `#082044` header with the purple
  rule on both apps; primary buttons `#8126af`; shield and logo replace the old files under the same names; recruiter
  PDF has the logo and the running header; default sender "ADI Labs Forge Authoring". The names test now allows
  "ADI Labs" (spec 3.5; legal to confirm) and also catches compounds such as "Anvil-ready". Running text that says
  "ADI Forge" is not renamed in this change (part of it is AI prompt text, which this work must not touch).
- **(found in the local run, chosen by Claude)** The RL Gym accepts only project IDs `prj_[a-z0-9]{4,40}` (database
  check), and Authoring's are UUIDs. The export sends `prj_` + the UUID's 32 hex digits; `run-reviews` accepts that
  form (and the UUID) and maps it back. Deterministic and reversible, so re-exports and review batches find the same
  project. The RL Gym may prefer to accept UUIDs instead; then this is one line.
- **Local run (22 Nov 2026, `apps/api/scripts/local-link-check.ts`, throwaway database, real RL Gym on 8200):**
  Studio's four Golden KYC edge cases (projected as Studio's `praxis_wire` does) validate and are stored; the same
  with Studio's recipe and outcome is refused (`TP_PRIVATE_GRADING_DATA`). Export of a Golden KYC project, qualified
  as `tpl_x5rwt6d5eu` v2, passes the RL Gym's schema, hash, active-template and fingerprint checks and stops at the
  package fetch (`FORGE_UNAVAILABLE`: the RL Gym still fetches packages from its Authoring stub on 8212). It imports
  once the owner points the RL Gym's `RLGYM_FORGE_URL` at this Authoring. 3 of the 4 embedded v8 tasks are not sent
  (`GENERIC_TOOL_UNDECLARED`, as in part 1).

## E-007 phase 2, Authoring part (24 Nov 2026, owner: "Phase 0 to Phase 4 as one Phase")

Source: adi-labs-design `shared/enhancements/E-007-verification-bench.md` §0 and §7, ROADMAP Phase A. Owner constraints:
no template changes, no new Authoring screens, S7's 5/2/0 is the scoring truth.

- **Task checks on a frozen snapshot** (`apps/api/src/tasks/task-integrity.ts`, report `praxis.task-check-report.v1`).
  They run on the content being approved, or on the approved record at Validate and Export. Each problem carries
  section, field, check code, severity, who fixes it (author, PM, template, ADI Forge, RL Gym) and whether trying
  again helps:
  - `STEP_TOOL_NOT_OFFERED`: an S5 step names a tool S3 doesn't offer (a tool the template doesn't declare at all
    stays the existing APR-13d problem, not reported twice);
  - `CRITICAL_WITHOUT_FAILURE`: a critical S7 criterion with no fail condition. A whole-task failure, a "0:" anchor in
    its partial credit (the golden KYC style) or the template's own default counts as one;
  - `S7_MAX_MISMATCH`, `S7_THRESHOLD_OUT_OF_RANGE`, `S7_SCALE_NOT_520`: numbers stated in S7's scoring rule that
    contradict the weights or the 5/2/0 scale. No numbers stated means nothing to contradict;
  - `PRIVATE_IN_AGENT_VIEW`: a private long text (40+ characters), or the task's own benchmark code (edge case,
    archetype, complexity), appears in a field the agent sees. **(chosen by Claude)** A pick-list value shared by a
    public and a private field (a party role) isn't a leak;
  - `UNRESOLVED_CLAUSE`: an S4 citation that doesn't resolve to a clause version approved by the time of approval,
    or to a current policy document of the project rule set;
  - `APPROVAL_STALE`: an approved record on another template version than the project's.
- **Where they run.**
  - Approval: the author's problems join the D18 checks, so the task goes back with them pinned. Anyone else's
    problem stops the approval with a plain message (`NOT_APPROVABLE`).
  - Validate: added to the validator's verdict.
  - Export for benchmark: a failing task isn't sent (`CHECKS_FAILED`, with the problems).
  - JSON: `GET /projects/:id/tasks/:taskId/check-report`.
- **Export receipt** `praxis.export-receipt.v1`, kept with the run (`RlGymProjectExport.authoring_receipt`, not sent).
  - For each task sent: export digest, record content hash, package, snapshot and check-report digests.
  - `receipt_sha256` is the JCS SHA-256 of the receipt. It's unsigned: signing is phase 7.
- **The RL Gym's answer per task.** It's accepted, duplicate (the same revision was received before, or the receipt
  was replayed) or rejected (blocked, or the export refused). **(chosen by Claude)** It's derived in Authoring because
  the RL Gym's receipt gives counts, not a list.
- **Benchmark review bound to the score pass.**
  - Each item shows its run, score pass and evidence digest (the RL Gym's `evidence_sha256`, else the episode's JCS
    SHA-256).
  - A decision sends the pass and digest it saw. Another pass gives `STALE_SCORE_PASS`, other evidence gives
    `EVIDENCE_CHANGED`, and a pass the RL Gym has since re-scored gives `SUPERSEDED_SCORE_PASS`. A decision on an
    older pass never stands for a newer one.
  - Choices are Accept (the score stands: agent failure confirmed), Dispute (task, rubric, grader or environment) or
    Can't assess. **(chosen by Claude)** Can't assess stays in ADI Forge (`kept_in_forge`), since the RL Gym takes
    only its five decisions. The others go with `verdict`, `score_pass` and `evidence_sha256`.

## Owner small-fix path and existing tasks (24 Nov 2026)

- **Owner:** "Keep the existing tasks which I authored." The stronger checks never block tasks approved before them
  (`STRONGER_CHECKS_FROM` = 24 Nov 17:34 UTC, commit 7c12b835):
  - their problems are warnings, with the gap "approved before the stronger checks";
  - they still export and run;
  - the export receipt marks them so;
  - approvals are never back-filled.
- **Owner:** "As long as it's a small fix I can do it myself" (SME time costs about $1000 a day). A PM or Admin corrects
  one field of an approved task on the console task page ("Correct this approved task"), with a reason:
  - every check runs on the corrected content first (submit checks, package check, stronger checks); a failing one
    changes nothing;
  - the correction is the human approval of a new revision: a new submission version, EDIT and ACCEPT reviews, a new
    approved record;
  - the earlier record is kept exactly (append-only); the author keeps authorship; the corrector is the reviewer;
  - the audit event is `task.corrected_after_approval`, with the changed paths;
  - Re-export sends the correction as the next revision (`corrects_revision`);
  - the task's author, or someone with a declared conflict, can't correct it.
- **Before every migration**, a local `pg_dump -Fc` of praxis_authoring_v2 goes to `~/adi-backups/authoring-<timestamp>/`
  (outside the repository). Migrations are additive only.

## E-001 §6b: edge-case families in Authoring (24 Nov 2026)

- **Contract with Studio** (agreed; Studio commits 4d6f712 and 3786a43):
  - Authoring pulls `GET /api/v1/templates/{id}/versions/{v}/edge-case-catalog` (edge-case-catalog.v2: families with
    variants, states, outcomes, outcome_fields). A 404 means Authoring uses the template's S4 edge cases.
  - Authoring holds the batches and writes `POST /api/v1/outcome-requests` (outcome-request.v1: verdict
    confirm/reject/cannot_decide, decision + fields + rationale + evidence, sme-/admin- pseudonyms, `second_check`).
- **Picker.** The SME's Benchmark panel picks a family and either every variant that counts (later ones too) or
  chosen ones.
  - `familyFocus` is stored beside `edgeCase`, so it's additive.
  - Older tasks show their family at read time, and their stored data is never rewritten.
  - Export sends the family's usable variants in `case_selector.edge_cases`. There are no new wire fields, and
    packages are unchanged.
- **Outcome batches** (tables `OutcomeBatch`, `OutcomeBatchItem`, migration 20261208000003, dump taken first):
  - Project → Benchmark → Edge-case outcomes shows the variants waiting for a person's outcome, including migrated
    ones.
  - The PM makes one batch for one SME on the project, or answers it as Admin acting for an SME.
  - The SME answers on the SME app's Edge-case outcomes page, and the bell shows it.
  - The second check is off by default (owner: SME time costs about $1000 a day); the PM can switch it on per batch,
    and then a PM or Admin other than the writer checks it.
  - The batch is written to Studio whole. A failed send keeps every answer, so the PM can send it again.
- **Defaults the owner may change:**
  - b: an outcome is a decision, a rationale and at least one piece of evidence to cite;
  - c: batches count as SME time (reporting only, not built yet);
  - d: variants are set per task, and a run can only narrow them (`narrowForRun`);
  - e: SMEs can add variants (through New edge-case family; adding to an existing family is next).
- **Data safety.**
  - `data-digests` job (counts and content digests of tasks, records, packages, submissions and exports).
  - Test `phase-a-data-safety`: Phase A migrations are additive only.
  - Verified 24 Nov: all digests equal to the coordinator's pre-Phase-A backup after the four migrations.

## D-056: S4 policy ids mapped to the environment's at export (owner, 24 Nov 2026: "4. Yes")

- **Problem.** A task's S4 cites ADI Forge's own id, and the benchmark environment knows its policies by other ids
  (golden-kyc-openenv@12: KYC-01 to KYC-04, GB-02, GB-03, GB-05), so the agent's `policy.read` returns 0 records.
  - All 4 authored tasks in the owner's KYC project cite the bank policy document 54e00852… at rs2.d1, not one rule.
- **Mapping source.** A reviewed file, `apps/api/src/anvil/policy-id-maps.json` (`praxis.policy-id-map.v1`).
  - Keyed by environment version, with each environment policy's text_sha256 (from Studio's @12 note: its rows have
    no version or content hash). It applies to the Studio template releases listed in `applies_to`
    (tpl_x5rwt6d5eu v8).
  - Entries map at document level, which is what the tasks cite. Rule-level entries are optional. Each entry has a
    reason, and `confirmed_by` stays null until the owner confirms it (mechanical, no SME time).
  - Proposed by meaning from rule set v2's approved texts. The APR-04 rule-clause map is not available in this repo.
    - 4 of the 11 rules map. 7 have no clear match and stay flagged.
    - Proposed: the document maps to KYC-02, GB-02, KYC-03 and GB-05.
  - **Owner decision, 25 Nov 2026: the document entry is confirmed to all 7 @12 policies** (KYC-01 to KYC-04,
    GB-02, GB-03, GB-05). The tasks cite the whole document and these are the environment's whole policy set, so
    every task gets the same full set (no hint of the case), and GB-03 stays readable for the custodial and teen
    tasks. The 11 rule entries stay proposed and unconfirmed, so they are not sent.
  - Interim only: E-002 (approved clauses served by `policy.read`) replaces this map once built.
- **Export only (coordinator: option 1).** Each task entry gains `policy_id_map` only for citations with a confirmed
  match: `{environment_version: "golden-kyc-openenv@12", map: {"<source id>": [env ids]}, policies: {id: {content_sha256}}, source_sha256}`,
    the RL Gym's accepted shape (fde41cf). content_sha256 is Studio's text_sha256.
  - The RL Gym applies it at reset.
  - The stored task, its approvals, its package (same hash) and earlier exports are unchanged.
  - A task with no confirmed mapping exports exactly as before.
- **Never guessed.** These cases are flagged as `POLICY_ID_UNMAPPED` and left out of the map:
  - a citation with no entry;
  - a citation at another content hash;
  - an entry that is not confirmed;
  - an entry with no clear match;
  - an id the environment does not declare.
  - Validate shows the flag as a warning owned by ADI Forge support. The export run lists it per task in
    `policyIdsUnmapped`, and the RL Gym panel shows it. It does not block.

## D-064: the S4 rule picker stores the content hash; picker citations export as clauses (KYC Judgment v1 A5; owner, 25 Nov 2026: "Accept recommendations")

- **Why.** KYC Judgment v1 S4 `expectedRules` is a `policy_citation` field (the rule picker). The picker stored the rule
  key and the published version id, but no content hash, and the clause export read only citations by rule UUID and
  hash, so `policy_clauses` was empty for every picker citation (feasibility note, 25 Nov).
- **Picker.** The library the picker reads gives each published rule version its `contentHash` (from the rule set
  content). A picked item stores it as `contentSha256`, next to `ruleId` (the rule key) and `ruleVersion` (the version
  id). The item's shape is otherwise unchanged; the hash is never typed or shown.
- **Export.** A picker citation (a rule key plus a version UUID) resolves to that exact version, and, when stored, the
  hash must match. The version id alone names the rule (golden tasks write `GB-01` for `R-GB-01`), and the clause id
  exported is always the library's rule key. It then exports the same `policy_clauses` entry as a citation by rule id, pinned
  per revision in the same way. A citation picked before 25 Nov (no hash) resolves by its version id alone, which is exact
  because a published version never changes.
- **Never guessed.** A wrong hash or an unknown version exports nothing and is a blocking
  `UNRESOLVED_CLAUSE` check (the author picks again). A version approved after the task is flagged for the PM.
- **Unchanged.** Document citations and citations by rule id. The D-056 id map reads only citations by id, so it neither
  maps nor flags picker citations: KYC Judgment v1 shares rule ids with the environment through C1.

## D-065: Validate warns on S5 follow-ups that decide the outcome (KYC Judgment v1 A6; owner, 25 Nov 2026: "Accept recommendations")

- **Why.** T2: procedure steps state duties, not outcomes. A step's conditional follow-up such as "if screening returns
  a possible match → finding.write, specialist.refer" hands the agent the answer the published rules should give.
  The adult joint KYC task had two such branches before its T2 correction.
- **Check.** `STEP_OUTCOME_BRANCH`: a follow-up with a condition (`if`) whose tools include an outcome tool
  (finding.write, finding.resolve, information.request, specialist.refer, recommend). One warning per branch, on
  `S5.steps[i].followUps[j]`, owned by the author, with the condition and the tools in the message.
- **Not flagged.** A follow-up with no condition (the documents.list → document.read chain), and a condition whose
  tools only read.
- **A warning, never a block.** Validate and the check report show it. It never sends a task back, stops an approval or
  a PM correction, or holds an export. It applies to every template, so v8 tasks that still have branches show it too.
- **Note.** The D-016 step drafter still suggests conditional follow-ups for finding.write and specialist.refer. The
  warning now flags them; changing the drafter is left for later.

## D-066: the environment's fact catalog, derived facts and stored suggestions (KYC Judgment v1 A1; contracts C1/C2 at Studio 1ba841d)

- **Catalog.** A project may hold the environment's fact catalog as it is (C2, owner kind `environment_version`), as
  well as its own (`project_scope`). fact-catalog.v1's additive `description`, `cardinality` and `derivation` are
  accepted. Earlier catalog versions stay (append-only, as before).
- **Rule library metadata.** The rule body gains an optional `library` block (C1 policy-library.v1): kind, issuer, ISO
  jurisdiction, subject (case or party), scope (process, customer types, product lines, channels), effect, effective
  mode (from_date or scenario_only), change (kind and summary) and a derived fact it `defines`. It is never defaulted, so
  every existing rule keeps its body and content hash. An edit that omits it keeps it, as conditions are kept.
- **Derived facts** (C1 `derived_facts`, for example `us_person` from citizenship alone; spec §15.6 Option A). A rule
  defines one; the definition is data, so the PM can change it with no code.
  - The definition may name catalog facts only, never another derived fact.
  - Its id may not be a catalog fact, and only one rule of a project may define it.
  - Other rules' conditions may name it: conditions are checked against the catalog plus the defined facts.
- **Stored suggestions.** `PolicyRuleSuggestion` (append-only, additive migration) keeps each AI suggestion against the
  exact rule version and content hash it was made for, with the server's checks. Suggested dispositions are now stored
  (once per version, hash, source, prompt and model) and answered with their `suggestionId`.
- **Only a PM adopts.** `POST …/policy/suggestions/:id/adopt` applies the suggestion's condition and library parts as an
  ordinary, audited rule edit (`policy.rule_suggestion_adopted`).
  - Refused when the rule changed since (`STALE_SUGGESTION`), or when the suggestion failed its checks
    (`SUGGESTION_HAS_PROBLEMS`).
  - On an approved rule it makes a new draft; the approved version and the rule sets are untouched.

## D-067: the AI enrichment pass over draft rules (KYC Judgment v1 A2; owner, 25 Nov 2026: AI Extract is supervised)

- **What.** A worker job (`policy.enrichment_requested`), started by a PM or Admin for the project or one document, within
  the daily AI cap. For each draft it suggests C1's library parts (kind, issuer, subject, scope) and a condition over the
  fact catalog (plus derived facts), and gives the PM one question when it can't decide. Prompt `enrichment/1`; the
  model is the policy assistant's (Vertex), mocked in tests and locally.
- **Never re-extracts.** It reads the rules already in the library. The California document goes through extraction as
  usual, then this pass.
- **Never touches an approved or excluded rule.** Their versions, hashes and the rule sets stay as they are; they are
  counted as skipped.
- **Jurisdiction codes are deterministic first.** The extraction's own values are mapped to ISO codes (US, US-CA and so
  on); the model only fills a gap; several codes are a question for the PM, never a guess.
- **Checked on the server.** A part outside C1's vocabulary is dropped and named as a problem. A condition that fails
  the catalog is dropped, and the PM gets a question. Every answer is stored as a suggestion for the exact rule version.
- **Pre-filled only where no person has edited.** A draft last edited by extraction or by this pass gets the valid parts
  written in (an ordinary draft edit by `enrichment:<run>`, audited as SYSTEM). A draft a person has edited is only
  offered the suggestion (A1 adopt). Nothing is approved: the PM's tick on each rule is the approval (A3).
- A rule that changed while the model was answering is left alone (`stale`).

## D-068: the PM's review queue, coverage on draft conditions and bulk confirm (KYC Judgment v1 A3; owner, 25 Nov 2026)

- **Queue.** `GET …/policy/review-queue` lists every rule whose latest version is a draft (approved and excluded rules
  are not in it), with its text and condition (in plain words) beside its source quotes, and the AI-filled library
  details. Flagged rules come first. The Policies page shows it under the workspace.
- **Flags** (computed by the server, deterministic):
  - `not_ready`: the existing readiness checks (definition and quotes).
  - `condition_not_set`: the PM has not set when the rule applies (C1 needs a condition, or null for always).
  - `condition_invalid`, `condition_not_quoted`: the condition fails the catalog, or no resolved quote says when the
    rule applies.
  - `library_incomplete`: kind, issuer, jurisdiction, subject or scope missing. `no_effective_date`: no from-date on the
    rule or its document (unless scenario-only).
  - `change_missing`: a new version of an approved rule without its C1 change kind and summary.
  - `coverage_needs_data`, `coverage_needs_environment_change`: Studio's stored answer for this exact version.
  - `needs_review`, `outside_scope`, `open_question`: the AI's dispositions and questions, and the annotation's open
    questions.
- **Coverage on drafts.** `POST …/review-queue/coverage` sends every draft condition with its version to Studio's
  coverage check and stores each answer in `PolicyCoverageResult` (append-only, additive migration) for that exact
  version and content hash. An edited rule needs a new check. Not connected: the queue says so and still shows every
  other flag. Benchmark's Validate is unchanged.
- **Bulk confirm.** `POST …/policy/rules/apply-batch`, one command. The server recomputes the queue; any rule that is not
  a draft, changed since, or is flagged refuses the **whole** batch (`BATCH_REFUSED`, with the list) and nothing
  changes. Otherwise each rule goes through "Apply to project" (the same checks), audited per rule
  (`policy.rule_applied`) plus `policy.rules_applied_batch`. A repeat with the same Idempotency-Key replays.
- The AI never approves: no path leads from a suggestion to Reviewed. The PM's confirm is the approval.

## D-069: the policy library export with its version chain (KYC Judgment v1 A4; contract C1 policy-library.v1 at Studio 1ba841d)

- **What.** `POST …/policy/library-exports` builds the project's library as C1 and keeps it (`PolicyLibraryExport`,
  append-only, additive migration) with its exact RFC 8785 bytes and their SHA-256. `GET …/library-exports` lists
  them; `GET …/library-exports/:revision` returns the exact bytes, with the SHA-256 in `x-policy-library-sha256`. The
  bytes are checked against Studio's C1 schema in tests (the contract files are copied into the test fixtures).
- **Which rules.** Every approved rule of the project, distractors included, never filtered by the owner's mandatory
  marking (C1 has no marking). A rule whose latest version is excluded, or was unticked, is left out. Drafts never appear.
- **Version chain.** Each rule carries every approved version, oldest first, with Authoring's own version numbers (gaps
  allowed); an unapply and re-apply copy with the same content collapses into the version before it. Later versions name
  `supersedes` and need the PM's C1 `change`. Rule sets are unchanged (they keep the latest version per rule); the chain
  is read from the immutable approved versions.
- **Identity.** (rule key, version, text_sha256). `text` is the PM-approved requirement wording and `text_sha256` the
  SHA-256 of its UTF-8 bytes; `source.quote` is the verbatim passage. Rule keys are Authoring's (`R-…`).
- **Both texts travel** (coordinator, 25 Nov; spec §16: `policy.read` serves the source text, as an environment
  setting). Each version also carries `requirement` (the PM-approved wording, equal to `text`) and `source_text` (the
  verbatim passage with enough context to stand alone: its whole sentence, or for a list item or fragment its whole
  paragraph with the line that introduces it), with `source_text_sha256`. Which one is served is the environment's
  setting; the identity hash stays on the approved wording, so task citations never change. Studio adds the three
  fields to C1.
- **Effective.** `scenario_only` when the PM marks the version so (never the first version); otherwise `from_date`, from
  the rule's date or else its document's.
- **Documents.** The PM sets each document's kind (official text or bank policy) and ISO jurisdiction
  (`PUT …/policy/documents/:id/library`, audited; additive columns). An official text needs where and when it was
  downloaded; its `capture.sha256` is the uploaded version's SHA-256.
- **Revisions.** The same library returns the stored export (same bytes, same revision); a changed library is the next
  revision. Exports never change once written.
- **Never guessed.** A missing condition (null must be set explicitly), library part, date, resolved quote, document kind
  or ISO jurisdiction, or a condition that fails the catalog, refuses the export with the whole list
  (`LIBRARY_NOT_EXPORTABLE`); nothing is stored.

## D-070: S4 citations by C1 identity, and C4's private expectedRules (KYC Judgment v1, A5 follow-up)

- **Why.** C1 makes (rule key, integer version, text_sha256) the only rule identity. C4's S4 `expectedRules` is a
  private policy_citation declaring `ruleId`, a number `ruleVersion`, `textSha256` and long-text notes, which Authoring
  refused at registration (review of the contracts, 25 Nov).
- **Registration.** A policy_citation that is private as a whole keeps every sub-field private and declares only the
  ones it uses; it may declare `textSha256` (text) and a number `ruleVersion`, and its note sub-fields may be text or
  long text. An unknown or retyped identity sub-field, or an agent-visible sub-field in a private citation, is still
  refused. Agent-visible citations (Marketing) are unchanged. The agent never sees a private citation.
- **Picker.** A form that declares `textSha256` stores C1's identity: the rule key, the version number and the text
  SHA-256 from the library (which now gives each published version both). Other forms keep version-id citations (D-064).
- **Export and checks.** An identity citation resolves to the project's rule with that key and version whose text hashes
  to the cited value; otherwise it is a blocking `UNRESOLVED_CLAUSE` and nothing is exported for it. Every
  `policy_clauses` entry now carries `text_sha256` (approved-task-export.v1, additive). One function computes the hash
  for the library export, the clauses and the picker.

## D-071: the US-person definition is flagged until approved (owner, 25 Nov 2026: Option A, citizenship only)

- The review queue returns `projectFlags`: `us_person_undefined` while no approved rule `defines` us_person, when the
  project's catalog has citizenship or a rule names us_person. The definition is data (D-066): under CIP a U.S. person is
  a U.S. citizen, and residency does not count.
- A rule whose condition names a derived fact whose definition is not approved yet is flagged `definition_not_approved`,
  so it can't be confirmed in a batch before its definition.

## D-072: one task covers every application type (KYC Judgment v1 §16, owner, 25 Nov 2026)

- A template's case selector may say `strategy: "stratified"`. It must then read a required multi-select
  (`S1.coveredApplicationTypes`) whose options are its values. The project's target is 1, and it gets ONE slot with no
  fixed case. `per_value` (the default) is unchanged: one slot and one task per value.
- The export sends the task's covered list as `case_selector.application_types` (in the selector's order, values only),
  with its edge cases. Every other template's selector is exactly as before.
- Validate warns (`ACCOUNT_TYPE_NAMED`, never a block) when agent-visible wording names one type: by the template's
  `validateHints` (fields, words and message, from Studio) when it has them, otherwise by the selector's values and labels.

## D-073: test-only projects (RL Gym, 25 Nov 2026)

- `Project.testOnly` (additive column, false for every existing project), set only when a test job creates the project.
- Its exports carry the top-level boolean `test_only: true` (rlgym.project-export.v1). The RL Gym keeps it for the
  project, labels it TEST and never puts it on a leaderboard. Other projects send nothing, so their export bodies and
  export ids are byte-identical to before.

## D-074: importing a library-based template (KYC Judgment v1 C4)

- An `anvil.template-execution.v2` template whose rules come from the policy library (it binds a fact catalog,
  `execution.policy_bindings`) may omit `federalPolicies`; any it sends are still checked. Others still need them.
- The pack template may carry Studio's `validateHints` (D-072).
- New append-only tables (PolicyRuleSuggestion, PolicyCoverageResult, PolicyLibraryExport) are on the app role's revoke
  list, so the application can never update or delete their rows on Cloud SQL either.

## D-075: console for the policy library (KYC Judgment v1, coordinator 25 Nov 2026: the PM never needs API calls)

- **Rule page → Library details:** kind, issuer, ISO jurisdiction, evaluated for (case or party), process, customer
  types, product lines, channels, effect, takes effect (from date or scenario only), change from the version before
  (kind and summary), the condition ("Applies always within its process" = null, or a condition over the case's facts),
  and "This rule defines a fact" (a derived fact such as us_person, with its definition over catalog facts).
  Bad JSON, a non-ISO jurisdiction or a change without a summary are named and never saved. Saving is an ordinary rule
  edit; on an approved rule it makes a new draft, which the PM applies again.
- **Policies page → Library setup:** each document's kind, ISO jurisdiction and (official text) where and when it was
  downloaded, with what C1 still needs; "Load the environment's fact catalog" (from the template's fact bindings,
  keeping the environment's catalog id, e.g. kyc-judgment-openenv.facts@1); "Export policy library (C1)" with the
  refusal's problems listed, and each export's exact bytes to download.

## D-076: copying a published rule set into another project (KYC Judgment v1; precedent: the v8 successor job)

- `run.ts library-copy --from <project> --to <project> --requested-by <admin email> [--apply]`, dry run by default,
  audited as SYSTEM with the requesting Admin, idempotent, one transaction.
- The documents the source rule set cites are copied byte for byte (SHA-256 checked); each rule arrives as a DRAFT with
  the same key, body and quotes, re-linked to the copy (`origin: library_copy`).
- No approval is carried across: rules and approvals are per project. The PM reviews them again in the new project, with
  the conditions and library details C1 needs. The source project is never changed.
- For KYC Judgment v1: the v8 project's rule set v2 (the federal document and the 11 rules) into the new real project,
  run for real only once that project exists and the coordinator has been told.

## D-077: the KYC Judgment v1 integration test project (coordinator, 25 Nov 2026)

- `run.ts kyc-judgment-test-project import|project|task --requested-by <admin email> [--apply]`, each phase a dry run by
  default, audited as SYSTEM with the requesting Admin, idempotent.
  - `import --file <proposal>`: Studio's joint proposal through the same checks and store as the proposals route (the
    store step is now one shared function), attributed to the client's Studio API client. A DRAFT: an Admin publishes.
  - `project --source-project <v8 project>`: on the published template, "KYC Judgment v1 — INTEGRATION TEST
    (test-only)" with testOnly=true, one slot, and only the federal document copied byte for byte (no rules, no
    approvals).
  - `task --project <id>`: a test SME account (marked test-only, the author) and one synthetic task covering all four
    types, submitted only if it passes the checks its approval re-runs. Refused on any project that is not test-only.
- Nothing is approved by the job: the owner approves in the console (the six checklist ticks, then Approve).
- S4 `expectedRules` is advisory (coordinator, 25 Nov), optional for every project (Studio's 6th form change).
- A stratified selector's package entry carries `case_selector: {field, values, strategy: "stratified"}`.

- `retire-draft --template <id> --reason "<owner words>"`: retires one unused, unpublished KYC Judgment v1 draft
  (the console retires published versions only), audited with the reason; refused for anything else. Used once, 25 Nov
  2026, for the draft imported without Studio identity (owner: "Authoring may retire it"). The import phase stores a
  new version when the latest is published or retired with another form, and refuses while a draft of another form exists.

## D-078: test-channel template activation exports only from test-only projects (RL Gym faa2805, 25 Nov 2026)

- The RL Gym's qualification receipt may name its `channel`. When it is `test`, Authoring's export gate allows the export
  only from a test-only project (D-073). A real project on that template version is refused before anything is sent,
  with: "RL Gym activated this template version in its test channel only: only a test-only project can export on it. A
  real project waits for the real release (a successor version)." The RL Gym refuses it too; Authoring does not rely on
  that alone.
- A version activated in the test channel can't later be activated for real, so the real release is a successor
  version. The real project's tasks then move to it with a successor job (as for KYC v8), without re-authoring; the
  approved records stay, and a person approves each successor revision.

## D-089–D-092: the Policy page redesign (owner, 26 Nov 2026: "Yes, build it")

The coordinator's numbers. What was built, and the defaults taken where the brief left a choice (owner may change):
- **D-090 documents.** Kind, jurisdiction, source URL, downloaded on and *in force from* stay editable after upload
  (`PUT …/documents/:id/library`, audited). No migration: `PolicyDocument.effective_from` already existed (set only at
  upload until now). A rule without its own date takes its document's date (the document of its resolved requirement
  quote, else any quoted document); its own date wins. The queue's flags, the tick's readiness, the rule-set preview
  and the C1 export all use the same inheritance. Jurisdictions are checked against real ISO 3166: every alpha-2
  country, and subdivisions of the US (50 states, DC, territories) and Canada. *Default:* another country's
  subdivision is refused with "use the country code"; a stored value that fails ("US-A") is reported, never rewritten.
- **D-091 one approval route.** A project "builds a policy library" when its template binds the environment's facts
  (`policy_bindings.facts`, as KYC Judgment v1 v4 does with 24). A fact catalog alone (clause conditions) does not count. There, the review queue is the only approval route on the page; the
  annotation table is not shown, and the server refuses to mark a flagged rule Reviewed by the tick or Mark reviewed
  (409 RULE_FLAGGED, the queue's own check). Unticking is never blocked. *Default:* other projects (Marketing) keep the
  tick exactly as before, because the library flags (condition, library details) don't apply to them. The batch limit
  of Confirm selected went from 200 to 500 rules so "Confirm all ready" stays one all-or-nothing batch.
- **D-092 review queue.** A table with next actions in a fixed order: Set when it applies → Fill in library details →
  Set the in-force date → Link to a source quote → Check the quote → Answer the open question → (then: complete the
  definition, say how it changes the version before, approve the definition first, check Studio's coverage) → Ready
  to confirm. Each row links to the rule page with `?focus=`, which opens that field. Filters: document, next action,
  jurisdiction, status and text; 25 a page (the shared pager). The US-person warning names the rule to approve.
- **AI suggestions.** "Suggest library details (AI)" shows its estimate first (rules, model calls, model) and runs for
  the current document filter or all drafts. *Default (D7 kept):* the dollar figure is shown to Admins only; PMs see
  "An Admin sees the cost estimate". The estimate counts characters / 4 per call at a list price by model family
  (`POLICY_AI_PRICE_USD_PER_MTOK` overrides it) and never calls a model.
- **D-089 no silent queue.** A requested enrichment or extraction whose outbox event no worker has taken within 60 s
  reads "No worker is running". `pnpm --filter @praxis/api worker:policy` runs a worker for the three policy events only
  (extraction, the annotation pass that follows it, enrichment), on its own queue, with none of the full worker's
  maintenance (no bundle-deletion sweep). The earlier ad-hoc scoped worker dispatched every outbox event; the 9
  non-policy events it took (25–26 Nov) have no handler in the full worker with SME supply off, so nothing was lost,
  but the 4 annotation passes after extraction in project 605fed3e never ran.

## D-093: the Policy page's fact list, fact filter and help (owner, 26 Nov 2026)
- **Policies tab:** for a policy-library project (approval route `review_queue`) the project page's Policies tab opens
  the Policy page; other projects keep the tab.
- **Fact list:** the Facts step has an expandable, read-only table of every fact a condition may name
  (`GET /projects/:id/policy/facts`): variable, description, type and allowed values, where it comes from (case data,
  or derived with the rule that defines it), and how many rules (not excluded) name it. The count links to the review
  queue filtered to those rules (`?fact=`; queue rows carry the facts their condition names). Search covers variable,
  label and description; 25 rows a page. A fact without a description in the catalog shows "No description"; nothing
  is made up. All 24 facts of `kyc-judgment-openenv.facts` v1 have a label but no description (26 Nov 2026).
- **Help:** `POLICY_PAGE_HELP` in `packages/shared/src/policy-help.ts` is the one source for the page's "How this page
  works" and the Support Bot's staff help pack (help/2.3).
- **Client boundary:** pure helpers live in modules without 'use client' (`library-logic.ts`, `queue-logic.ts`,
  `facts-logic.ts`); `test/client-boundary.test.ts` fails if a server module takes a plain function from a client one.

## D-094: the rule page of a policy-library project shows only what the library and the run use (owner, 26 Nov 2026)
Owner: "Why we have this? If its from old page and it has nothing to do with current re design or Run we should not
confuse this" (rule R-ELSEWHERE-TEEN-JOINT-ACCOUNT-AGE, project 605fed3e). In the spirit of D-091.
- **Layout (review_queue projects only):** status and the one next action, with Exclude (drafts) or Bring back
  (excluded); the requirement beside its source quotes and the quote check; when it applies in plain words and the facts
  it uses; Library details; the in-force date (own or inherited); a fact it defines; listed exceptions; version
  history; an editor for the text, date and quotes. Every other project's rule page is unchanged.
- **Not shown there (data kept):** the Annotation section and its history, the older Definition fields, and "Define
  with AI". Field by field from the C1 export (`library-export.ts`): it uses title, requirement, condition, listed
  exceptions, `effective.from` (or the document's date), the library details (kind, issuer, jurisdiction, subject,
  scope, effect, effectiveMode, change, defines) and the requirement's source quote. It does not use Type, Who sees it,
  Applies to (actors, actions, entities, channels, locales), Prerequisites, Precedence, Required evidence, Suggested
  check, Noted uncertainty, Effective to or "effective when", or the annotation. Type and Applies to still appear in the
  editor while the definition check asks for them (the check itself is unchanged: enforcing checks stay enforcing).
- **Open questions:** in a policy-library project the annotation pass's open questions no longer flag a rule
  ("Answer the open question"); questions from the AI suggestions (enrichment) still do. Other projects are unchanged.
- **Exclude:** the existing exclusion (reason required, recorded, the version kept) is now on the rule page's status
  card, and each queue row links to it. New: "Bring back for review" (`POST /policy/rules/:ruleId/restore`, reason
  required) copies the excluded version into a new draft; the excluded version and its reason stay in the history. An
  approved rule is not excluded directly (edit it to make a draft, then exclude that).

## D-120 and D-109: 10 rows a page everywhere; Help on signed-out pages (owner, 27 Nov 2026)
Owner: "D120 -- 10 , D109 yes (for authoring)".
- **D-120 (layout only):** every client-paged list uses the one shared `PAGE_SIZE` (10, `packages/shared/src/pagination.ts`);
  the shared pager's default is that constant too. The Policy page's review queue and fact list moved from 25 to 10.
  "Showing 1–10 of N", the page number in the URL and "Confirm all ready" (which works on the whole filter, not the page)
  are unchanged.
- **D-109 / D-110:** `GET /api/v1/help/public?app=sme|console&path=…` (public, rate-limited, cacheable) returns the fixed
  help-pack text (`apps/api/src/support/public-help.ts`) for a page anyone can open without signing in, and 404 for
  any other page. No Support Bot, no model call, no spend; no project, rule, task or user data. Pages: SME app welcome,
  sign-in, forgot password, set password, opportunities (list and detail), tutorials, privacy and terms; console sign-in
  and change password. Each term has its meaning and an example, and each page says what to do if stuck. The panel
  (`PublicHelp`, packages/shared/src/ui/public-help.tsx) has no question box. Signed-in pages keep the Support Bot.
  The parked partner sign-in pages are not covered.
- **Tutorials hidden (owner, 27 Nov 2026: "These videos are outdated ... Right now you can hide this page"):** one switch,
  `TUTORIALS_ENABLED` (env, off unless `true`/`1`; `packages/shared/src/tutorials-switch.ts`), read by the API, the
  console and the SME app. Off: no Tutorials link (console menu, SME app header, partner portal menu), `/tutorials`
  redirects to Home (`/` in both apps, `/partner` for partners), the console's tutorial files answer 404, and neither
  the help pack nor the public help mentions Tutorials. On: everything as before. Nothing deleted (pages, videos,
  guides and help text kept). The per-template tutorial video on a task page is a different feature, unchanged.
  Owner, 27 Nov 2026: "Its by default off in QA. Its on only in Staging." Terraform `tutorials_enabled` (default
  false) sets TUTORIALS_ENABLED on the API, worker, jobs, console and SME app; only `infra/terraform/envs/staging/main.tf`
  sets it to true. QA (local and the demo project) and production leave it unset, so it is off. Regenerate the videos
  before staging (D-124).

## D-126: rule page aids for the review with Jose (owner, 27 Nov 2026)
Owner: "highlight the fix next to the field"; Jose: "We can answer the question in a text box. Use AI to decipher the
answer and fill the fields."
- **Field links** (RULE_FIELD_LINKS_ENABLED, on unless false): "To fix" lists every open problem as a link to its field;
  the field has an amber outline and a plain-words hint with an example that goes away once filled in; a sticky "Next
  problem" bar, "Ready to approve" when nothing is left (approval stays in the review queue). Map in
  `apps/web/components/policy/fix-logic.ts`. No check, flag or server rule changed.
- **Answer box** (always on, no cost): under each open question; the answer is stored verbatim with who and when in
  `PolicyQuestionAnswer` (append-only, additive migration). Saving changes no field.
- **"Fill from my answer"** (AI_ANSWER_ENABLED, off unless true): one call on the policy model; proposals are checked
  against the library vocabulary and the fact catalog (never an unknown fact, never a quote) and shown before → after;
  accepting is an ordinary rule edit (a new draft, every check unchanged). Daily budget AI_ANSWER_DAILY_BUDGET_USD
  (US Central day); at the budget the button reads "AI answers are paused for today (budget reached)". Cost per call
  is stored and logged. Measured on gemini-3.8-flash: about $0.0006 per answer.

## D-127: the one-rule review screen, AI suggests exclude, AI understood, and production serving (owner, 27 Nov 2026)
Owner: "If I am getting confused… Everybody will be confused"; "Whole idea is to make it easy for user"; "fix the speed
issue"; "you should build everything.. then give me to fix the rules".
- **One-rule screen** (`/projects/:id/policy/review`, RULE_SIMPLE_REVIEW_ENABLED, on): the single place experts review.
  Correct, approve = the existing Mark Reviewed (every check unchanged); Change something = the answer-fill engine,
  before → after, accept; Exclude with a reason (AML / business customers / duplicate of a picked rule / other, typed).
  "To fix" with one-click fixes (missing library detail, a quote not found word for word, it always applies, in-force
  date). The review queue's rows open it; the full rule page stays under "Advanced".
- **AI suggests exclude**: a pass stores a suggestion per draft (belongs / exclude, category, one-line reason, the rule
  to keep for a duplicate, confidence); grouped by reason with a tick for the sure ones; "AI is unsure" (low confidence,
  else category "other") is never ticked by a group tick; Keep is recorded; exclusion audit keeps both the AI suggestion
  and the person's decision. The AI never excludes.
- **What the AI understood**: plain lines with the exact source words per line, each checked word for word on the
  server; applying adds only found words where a line has none and sets "always applies" only on a rule with no
  condition; nothing removed or approved; open questions become questions on the rule.
- **Stricter quote check**: approval needs every quote found word for word (approved versions unchanged).
- **Production serving**: the console and SME app run `next start` from `.next-prod`; the API as before.
  Deploy = `git merge --ff-only <commit>` in the serving checkout → `scripts/build-prod.sh` (builds into `.next-build`
  while live keeps serving) → stop the serving tab → `scripts/serve-prod.sh --no-build` (swaps the build in, a few
  seconds) → `scripts/warm.sh`. A migration (`prisma migrate deploy`) goes before the swap. Rollback to next dev: stop the
  tab, `scripts/serve-dev.sh`.

## D-128: one-click Correct, expert-confirmed lines, clarifications, every blocker inline (owner, 27 Nov 2026)
Owner's words: "To fix anything I need to go back to Details page"; "This is correct rule. Why it should match exact
quote… I cannot change the rule book or policy"; "All I can say is this is the correct interpretation of rule and it is
correctly applied when"; "Change something means he clarifies how the rule is to be interpreted"; "Hopefully this fix
rolling out is final".
- **"✓ Correct, approve" is the expert's confirmation** (subtitle: "This is the correct interpretation, and it applies
  when shown above."). A line with no words from the document no longer blocks approval, on the screen, in the review
  queue (Confirm all ready) or on the server. On approval each line (requires, applies, exceptions, where) is recorded on
  the version (`PolicyRuleVersion.backing`, migration 20261211000000, additive) as `document_quote`, `expert_confirmed`
  (who, when, the document version, section/page when known) or `expert_clarified` (the clarification, who, when). The
  audit row of the approval carries the same; the C1 export gives each version a `backing` object (a rule approved with
  no requirement quote names its document, with an empty quote). The screen shows a grey tag per line.
- **Still blocking**: an unanswered question (a saved answer now settles it), a choice the system can't default (the
  requirement type, a library detail it can't infer, how a changed rule differs), and a stored quote that isn't in the
  document ("…: remove it", one click). "Fix the words" is gone: the reviewer never edits text to match the document.
- **The system fills in first** (`policy/prepare.ts`, no AI, no cost): the document's own words for each line
  (`document-words.ts`: tables, headings, wrapped lines; spacing, case, Markdown and PDF breaks ignored for the match, the
  document's exact text stored, kept only if the quote check finds it), a stored quote replaced by the document's words
  when found, field paths left by extraction ("rules.9.requirement") removed, "always applies" where no condition was set,
  "applies everywhere" where nothing says where, kind/issuer/jurisdiction from the document, the process when the
  template binds only one, and "clarifies" for a new version whose requirement and condition are unchanged. One system
  edit per rule (actor `system:prepare`, audited); the AI's suggestions on the rule are carried over to the new version.
  Runs when a draft opens on the one-rule screen ("To decide" only), and as `scripts/prepare-pass.ts --apply <project>`.
- **Change something = a clarification**: the answer engine may now also rewrite the requirement, who it applies to (in
  words) and the exceptions; accepted lines are backed `expert_clarified`. `GET /projects/:id/policy/clarifications`
  (and `?format=json`, linked on the screen) lists every clarification and answer, verbatim, with what was accepted.
- **Every remaining blocker has an inline control** on the one-rule screen; an excluded rule comes back with "Bring it
  back for review" there.
- Final check on a copy of the live data (backup ~/adi-backups/authoring-20261127-144443-pre-final-check): 119 drafts,
  all can reach "Ready to approve" on the screen; 103 in one click; 12 after answering their question; 4 after choosing
  library details; Confirm all ready 102; C1 export 198 rules / 210 versions, 0 problems, every version with its backing.
- **Same release, owner feedback on the live screen (27 Nov)**: after Correct or Exclude the next rule in the current
  list opens at once ("Approved: <title>. Rule k of N."; "All done in this list" at the end, with links to Confirm all
  ready and the export); counts, progress and badges come from the server render after each action; "← Previous rule" /
  "Next rule →" buttons with the A/C/X/N/P keys shown; Show, search, page, rule and `from` live in the URL, so "← Back to
  review" on the full rule page, "← Back to the review queue" (the queue's filters are in the URL, the row highlighted)
  and the browser's Back all return to the same place, refreshed. Accepting a change does not jump on: the rule stays
  open for "✓ Correct". The R-ACCENT case (condition null, unquoted "when" words, shown as "always applies") is made
  consistent by prepare (applies everywhere, the words cleared); an `outside_scope` question now shows its answer box,
  so nothing that blocks is invisible (unit test: every counted "To fix" item renders with words and a control).

## D-129: the KYC Judgment run path, Authoring's parts (owner, 27 Nov 2026: "Yes, approve and build")
- **C1 policy-library v1.1** (Studio 75b97ba): schema_version `adi.utility.policy-library.v1.1`; each rule version
  carries one `backing` {kind: document_quote | expert_confirmed | expert_clarified, by (the expert's Authoring user
  id), at, clarification}. Collapsed from the per-line record (D-128) over the lines that make a claim about the
  document: Requires, Applies to, and Exceptions when listed; any expert line makes the version expert-backed,
  clarified wins (the latest clarification, word for word). "Where" (the library details) does not decide it (never
  quote-backed in C1). Without a document quote, `source` names its document only (no `quote`) and `source_text` is
  left out. `scripts/library-dry-run.ts` builds the file read-only.
- **Coverage checks per template:** a template's environment key (execution.environments[0]) picks the version checked
  against (`STUDIO_COVERAGE_ENVIRONMENTS`, JSON; default KYC Judgment -> `kyc-judgment-openenv-test@4`, the released key
  later); other templates keep `STUDIO_SEED_FAMILY` (Golden KYC unchanged). Fixes Validate checking KYC Judgment
  against golden-kyc-openenv@12.
- **Approved-task export:** `GET /integrations/anvil/exports/tasks/{task_id}/revisions/{revision}` (ANVIL key, scoped
  to its client, read only) serves approved-task-export.v1, bare, from the stored authored package: task sha256 = the
  package hash, the template (lineage, version, the RL Gym receipt's spec hash), case selector, frozen policy
  snapshot, cited clause versions, the actor payload, the private part by reference and hash only;
  package_sha256 = RFC 8785 of the rest. `scripts/task-export-dry-run.ts` builds one read-only.
- **Export to RL Gym** already names the template version from its latest RL Gym qualification receipt: a released
  version Studio qualifies is picked up with no change here.

## D-130: the owner's content decisions on 605fed3e, and "Change something" always regenerates the condition (owner, 27 Nov 2026)
- **Content decisions** (owner: "1. Yes 2. Yes … 6 Ok", then "3. Yes"; applied with
  `apps/api/scripts/owner-decisions-20261127.ts`, every change audited as the owner's decision, nothing approved by the
  tool):
  1. The four documents are in force from 2026-01-01. The two versions dated 2026-11-27 got new versions dated
     2026-01-01; approved versions are never changed.
  2. RC-1…RC-4 became scenario-only next versions of their v1 rules, with change kinds from the RC table. The v2 rules
     and three folded rules are excluded.
  3. The corrected conditions: only `body.condition` changes.
  6. The AB 60 rules apply when California governs, and the California compliance statement is excluded.
- **Order:** an in-force version can't be corrected once a scenario-only version follows it, so the owner fixed the
  conditions first and the merge ran after. The merge refuses to run before that.
- **Pass A defect:** "✎ Change something" saved new "applies to" words, but the checked condition stayed the old
  (inverted) one, and that was approved. Fix:
  - when a proposal changes the words without a condition, a second AI call (answer-fill/2) works the condition out from
    the words. It is checked against the fact catalog like any proposed condition, and shown before → after. If none can
    be worked out, a message names the condition that would stay.
  - accepting the words also accepts the condition proposed with them.
  - the one-rule screen shows "Checked as: …" under "Applies to" whenever the checked condition differs from the words.

## D-131: Move to the newer version of the same use case, Admin only (owner, 28 Nov 2026)
- **Owner:** "yes approved. Its a neccassry feature. This should be a Admin function." Also: "I cannot spend 1000 $"
  (an SME day), and "for the same use case". A spec exception to "the template version is frozen at submit".
- **Rule:** a submitted project may move to a newer **published** version of the **same lineage** when it is the same
  use case:
  - the same form fields (keys, types, required, item fields included);
  - the same rubric criteria (id, evaluator and version, default weight and critical flag);
  - the same environment family (`kyc-judgment-openenv@1` and `@2` are one family).
  Help text, labels, the form's id, limits and Studio's version may differ, and are listed before the move. A different
  use case is out of scope.
- **Who:** Admin only (`GET`/`POST /projects/:id/template-move`; the panel on the project page). Not offered while any
  task is being written or reviewed.
- **The move (one audited, idempotent transaction):**
  1. the project's template id and version point at the successor (`project.template_moved`);
  2. each approved task's latest record is carried word for word: title and sections unchanged, only the form reference
     names the successor's form (as `marketing-form-v2` did). The SME stays the author. The task input records
     `carriedForward` (praxis.carried-forward.v1: from record, content hash, both versions, words hash);
  3. the approval checks run on the successor: submit checks (author attestations kept as the SME made them), the RL Gym
     package built on the successor's execution and its limits, and the stronger checks. One failure → nothing changes;
  4. each task is SUBMITTED, with a new submission version and policy snapshot, and waits in Reviews
     (`task.carried_forward`). Moving again returns `already_moved`.
- **Untouched:** rules, documents, rule sets, rule approvals and every earlier approved record. Nothing copies an
  approval: a person's Approve writes the new record (on the successor), which replaces the earlier one in exports.
  The SME's earning is once per task, so a re-approval pays nothing again.
- **Export:** the owner chose to approve again on the newer version ("Yes, approve again"; the alternative was to export
  the v4 package under the newer activation). After the approval, Export builds the package on the newer version and
  sends it as revision 2 with `corrects_revision: 1`. The body's `template` names the project's current version
  (`forge_version`) and the RL Gym activation's spec hash, from its qualification receipt. The RL Gym confirmed on
  28 Nov that intake picks the activation from the body's `template.id`/`version`, checks that hash, reads only `actor`
  and `private` from the package, and takes a revision 2 with no earlier import as a new task. No export change was
  needed.
- **After a move:** the panel stays, as "Moved to version N", while carried tasks wait for approval, and lists them.
- **Checked on a copy of live 605fed3e** (v4 → v6): carried word for word, the Admin's approval writes a v6 record,
  d451ebec unchanged, 337 rule versions byte-identical, the export names forge v6 on `tpl_xcbc2brsxg@4`.


## D-132: the owner's expert answers on 605fed3e's KYC Judgment library, as drafts (owner as the expert, 28 Nov 2026)
- **Source:** the "Answers" of SME-QUESTIONS-KYC-JUDGMENT-28NOV.md, relayed by the coordinator. They were applied with
  `owner-decisions-20261127.ts --expert-answers`: one draft per rule from its latest approved version, audited as the
  owner's answers. Nothing is approved by the tool; the owner approves on the one-rule screen.
- **Drafts:** R-TEEN-JOINT-ACCOUNT-ADULT-ELIGIBILITY v2 (answers 1 and 2), R-BANK-SPECIFIC-RISK-WEIGHTS v2 (4),
  R-CUSTOMER-RISK-FACTORS v2 (5), R-MARRIED-NAME-AND-MAIDEN-NAME-PROOF v2 (6). Answer 3 needs no change.
- **Answer 2 goes on the teen joint rule:** R-RELATIONSHIP-PROOF-OPTIONS is about custodial accounts, and its in-force v1
  can't be corrected once its RC-3 scenario version follows it (D-130).
- **Backing:** a line whose words the answer changes drops its copied document quote. Once approved, that line is
  recorded as confirmed by the expert, not as backed by a quote that doesn't say the new words.
- **Answer 3, folded** (owner: "Yes, fold the school-record rule into the RC-3 version"). R-SCHOOL-RECORD-CASE-UPDATE
  was a first version in force from 2026-01-01, and a first version can't be scenario-only. Its sentence and condition
  became the v3 draft of R-MINOR-PASSPORT-RELATIONSHIP-PROOF-EXCLUS, the RC-3 scenario version, with both rules' quotes,
  and R-SCHOOL-RECORD-CASE-UPDATE was excluded (`--fold-school-record`, as in decision 2).

## D-133: conditions for 605fed3e rules that had none, from the rule's own words (owner decision D-193, 29 Nov 2026)
- The owner: "Yes, go with your recommendation for D-193". A rule with `condition: null` applies to every case.
  - The RL Gym key listed R-MARRIED-NAME-AND-MAIDEN-NAME-PROOF as decisive on 414 of 432 cases, but only 78 have a name variant.
- **Drafted** (`owner-decisions-20261127.ts --d193-conditions`). These five rules' own words name a situation a catalog fact already expresses:
  - R-REMOTE-ACCOUNT-NON-DOCUMENTARY-CHECK: `opening_channel eq remote`;
  - R-US-PERSON-IDENTIFICATION-NUMBER: `citizenship eq US`;
  - R-NON-US-PERSON-IDENTIFICATION-NUMBER: `citizenship ne US`;
  - R-INDIVIDUAL-ADDRESS-TYPES: `customer_type eq individual`;
  - R-INDIVIDUAL-ACCOUNT-REQUIRED-DATA: `product eq individual`.
- **How the drafts are made:** each is a v2 draft. Only the condition and the Applies-to line change, the quotes stay, and the change kind is `clarifies`. Nothing is approved.
- **Not drafted: R-MARRIED-NAME-AND-MAIDEN-NAME-PROOF.** No fact in `kyc-judgment-openenv.facts@1` says whether the names differ.
  - We don't invent a fact, and `document_kinds = marriage_certificate` would be wrong, because the rule applies exactly when that proof may be missing.
  - Proposed: `name_variants`, an enum list with the values `married_maiden`, `accent_or_transliteration`, `double_surname`, `suffix`, `middle_initial`, `nickname`, `swapped_first_last`. It would also give conditions to the six other name-variant rules.
  - It is a Studio and RL Gym change (a TS row).
- **The rest of the 55 rules with no condition, left as they are:**
  - 25 are universal;
  - 11 more need a fact the catalog lacks (screening outcome, cash-intensive business, high-risk country, TIN kind, a policy update inside a customer document);
  - 9 depend on a result the agent works out (the risk rating, the verification result, missing information). For these, a case-fact condition would be circular. They are flagged to Studio and the RL Gym.
- **Details:** the shared notes file `authoring-d193-conditions.md`.

## D-134: the Policy page in the owner's tab design, and the export's full SHA-256 (owner decision D-199, 29 Nov 2026)
- **What the owner said** (29 Nov, after export r4): "Sha is trunctated. I think this page is getting redesigned right? I have already given u a new design right".
  - The design is `praxis/mockups/policy-tabs.html` in the design repo (27 Nov).
- **Five tabs.** A policy-library project's Policy page now has five tabs under the setup checklist: 1 Documents, 2 Extract candidates, 3 Facts, 4 Review rules, 5 Export & publish (`components/policy/policy-tabs.tsx`).
- **The tab is in the URL.** The selected tab is in `?tab=`, so reload, Back and a shared link keep it.
  - Without `?tab=`, a link into the review queue (`fact`, `qf`, `queuePage`, `hl`) opens Review rules.
  - Otherwise the page opens on the checklist's next step.
- **Panels are hidden, not removed.** Every panel is still rendered and only hidden, so each table keeps its own state and URL parameters.
  - A link to an anchor in a panel opens that panel first: `/policy#review-queue` from the rule pages, and the checklist's `#documents`, `#facts`, `#ai-suggestions` and `#export`.
  - The fact list's rule counts link with `tab=review`.
- **Markup and layout only.** Every action and gate is the same component as before: the review queue, Review rules one at a time, Publish rule set, Export policy library (C1) and the checks.
  - **One move:** AI preparation (AiSuggestions) moved from the top of the review queue to the Extract candidates tab, where the mockup puts it, with its own document choice. It is the same step for every draft or one document's drafts.
  - Projects that don't use the review queue keep their page unchanged.
- **The full SHA-256.** Each export row shows the file's full SHA-256, wrapping, with a Copy button, labelled "File SHA-256 (for Studio)" and explained as bytes_sha256, the value Studio's Rule imports asks for (`components/hash.tsx` `FullHash`).
  - Other short hashes (document versions, rule set digests, source quotes, task review sources, receipts, bundles) use `ShortHash`: the short form, the full value on hover, and Copy for the full value.
  - 2 Dec 2026 (overnight list): the template pipeline's "Output SHA-256" was the last hash cut short with no Copy (cut by the column width). It now uses `ShortHash` too.
- **Tables in the tabs (§3a, from the D-197 audit):**
  - the export list is now a paged table;
  - the document details list is paged;
  - the documents, export, published-versions and facts lists say what creates their first record;
  - the fact search shows "No matches for 'x'. Clear search";
  - published versions show a loading line instead of "No rule set published yet." while they load.
  - The list pieces live in one file, `components/table/record-table.tsx`, so the coming shared table component replaces them in one place.
- **Help.** Each tab ends with help in plain words, with an example (`POLICY_TAB_HELP`). The page help, which the Support Bot reads, describes the tabs and the export's file SHA-256.

## D-135: E-012 §3.4, the rule check on every rule before the expert sees it (owner, 28 Nov 2026; built 29 Nov)
Design: adi-labs-design `shared/enhancements/E-012-policy-library-decoupling.md` (approved 28 Nov, decisions §8.5).
- **What runs.** Studio's format check, read-only and local, on every rule (`apps/api/src/policy/rule-check.ts`). It checks against the rule-check package Studio publishes (`adi.studio.rule-check-package.v1`: the fact catalog and the codes the cases carry), not a network call.
  - Studio accepted the contract and built it (29 Nov). `src/policy/check-package/` holds **Studio's own v1 file**, copied as is (package_sha256 `cf3eebb6…c807`, publisher studio, Studio's C2 catalog `kyc-judgment-openenv.facts@1`, 24 facts). The hash is checked on load. Studio serves it at `GET /api/v1/integrations/authoring/rule-check-packages/kyc-judgment-openenv.rule-check` (and `/versions/{n}`); a pull from there can replace the copy once Studio is deployed and its key is set. A new catalog or code is package_version 2, never a rebuilt v1.
  - The project's stored catalog has lost C2's `cardinality` (citizenship and document_kinds are "many"); the package keeps Studio's. `scripts/rule-check-package.ts` remains for making a stand-in package from a catalog file.
- **Mechanical problems: the system fixes them.** They are part of the existing prepare pass when a draft opens (one audited system edit, `preparedBy: system`, `checkFixes` in the audit), and the review screen shows them as "Fixed for you" in plain words:
  - a value spelled out instead of its code ("California" → "CA", "US-CA" → "CA", "United States" → "US", "Adult Joint" → "adult_joint");
  - a number or yes/no written as text; one value written as a list; several values with "is" (→ "is one of"); "is one of" with one value;
  - no in-force date on the rule or its document: the one date the document states ("Effective January 1, 2026"); none or several, and it goes to the PM.
  - An approved version is never changed: its fix is listed for the PM ("make a new version").
- **Fixes it can't make for certain go to the PM, never the expert:** an unknown fact (with the near one), a value no case carries, no in-force date anywhere (set the document's date on the Documents tab), library details missing, a new version that doesn't say how it changes.
- **Meaning problems are one batched question list** in plain language, one choice per question, which the PM copies and sends in one sitting: a condition that can never be true; a country code that is also a US state; two rules that say opposite things in the same situation about the same thing; a rule that needs a number the cases don't carry (a risk score).
- **Nothing blocks the expert.** The review screen's buttons and checks are unchanged. Export & publish stays the hard stop.
- **Where.** `GET /projects/:id/policy/rule-check` (PM or Admin, read only) and the "Rule check" panel at the top of the Review rules tab. Help: "RULE CHECK" (E-012 §6) and the Review rules tab help.
- **On a copy of 605fed3e (29 Nov):** 201 rules checked; 0 mechanical fixes and 0 PM items (the library already passed export); 7 questions (5 risk-rating rules the cases can't grade, 2 possible conflicts: AB 60 accept vs "alone does not satisfy §1.3", RC-3 information request vs the minor-passport exclusion). The first conflict rule matched 8 pairs; it now needs the two rules' words to be mostly the same.

## D-136: E-012 §3.1, "Publish library revision" and Studio's pull by number (owner, 28 Nov 2026; built 29 Nov)
- **One action, renamed.** The C1 export already made immutable, numbered, hashed revisions with who and when (`PolicyLibraryExport`, append-only in the database since it was added). "Export policy library (C1)" is now **"Publish library revision"** on the Export & publish tab (PM or Admin), with the same checks: anything missing is listed and nothing is published; an unchanged library makes no new revision. Existing revisions (r1–r4 of 605fed3e, `plx-c4447c1b5b313d1a-r4`) are untouched.
- **The revisions list:** number and export id, date and who published it (name), rules and versions, the change from the revision before ("Rules: 1 added, 1 changed.", with "Which rules"), and the file's full SHA-256 with Copy. Paged at 10.
- **Studio's pull** (agreed with Studio, 29 Nov), ANVIL key, scoped to the key's client (another client's project is 404), read only:
  - `GET /api/v1/integrations/studio/policy-libraries/{project}/revisions/{n}` → `adi.authoring.library-revision.v1`: `project_id`, `revision`, `revision_id` (the export id), `library_sha256`, `published_by` (user id), `published_at`, `library` (the C1 file). The stored bytes are the library's JCS form, so `library_sha256` = the file SHA-256 the list shows; checked on the 605fed3e copy for r1–r4.
  - `GET …/revisions` → the list (revision, export id, sha256, rules, versions, published_at).
- **Not in Authoring:** approving a revision for runs, the change report and answer-key regeneration are Studio's (E-012 §3.3). Help: "LIBRARY REVISION" and "PUBLISH LIBRARY REVISION" (E-012 §6), checklist step 5 and the Export & publish tab.

## D-137: the SME app forwards only SME and public API routes (D-088, before any public host; 29 Nov 2026)
- **Before:** the SME (candidate) app's server forwarded every `/api/v1/*` route to the API, admin routes included; only the API's role checks protected them.
- **Now:** `proxyApi` takes an `allow` check, and the SME app passes `candidateRouteAllowed` (`packages/shared/src/candidate-api-routes.ts`). A route that isn't on the list gets 404 at the SME app and never reaches the API. The console (web) app keeps no list.
- **The list** (`candidate-api-routes.generated.ts`, 131 method + path patterns) is generated from the API's own route table: every route declared `access: 'candidate'` or `'public'`, built with every route-registering flag on (field suggestions, rubric recommendations, SME supply), minus provider webhooks, `/integrations/*` and the OpenAPI file. `apps/api/test/candidate-api-routes.test.ts` fails when the list drifts (`UPDATE_CANDIDATE_ROUTES=1` rewrites it) and checks that no staff, partner or service-key route is on it.
- **Paths are matched strictly:** `:param` is one non-empty segment; an encoded slash or backslash, or a dot segment, is refused; HEAD counts as GET; OPTIONS is not forwarded.
- **The SME app's own calls:** a test scans its browser code for every literal API call and checks each one is on the list.

## D-138: the rule page's condition and defined fact as rows, not JSON (D-122; 29 Nov 2026)
- "When it applies" and a derived fact's "True when" are rows: the fact (with its label), how it compares (only the operators the fact allows), and the value. Facts with allowed values are a dropdown, or ticks for "is one of"; yes/no is a dropdown; "between" takes a low and a high value. Several rows combine as "all of these" or "any of these".
- The facts come from the project's fact list (`GET /policy/facts`), so a rule's defined facts can be used; a definition can use case facts only.
- A condition deeper than one level ("not", nested groups) is kept exactly as it is and edited as written under "Advanced (Admin)". Saving is the same rule edit as before, with every server check unchanged; incomplete rows are named and nothing is saved.

## D-139: the remaining D-121 list fixes (29 Nov 2026)
- **Approved task exports (`/dataset`):** a search the API runs (record number, record id, workflow, source hash; `GET /dataset/records?q=`), page 1 on each search, "No matches for 'x'. Clear search", and an empty state that says what creates the first record.
- **Similar tasks on the task review page:** chosen from a "Compare with" dropdown (UI standard §3.11), not a row of buttons.
- **Left as they are:** held tasks (off-limits panel). The Policy page's tables were done in D-134.

## D-140: projects built from the template's sections, bank profiles and the SOP library (E-021 §3.5 steps 1–3; owner approved E-021 and E-022, 30 Nov 2026)
- **The form (`praxis.template_profile.v2`, `packages/shared/src/template-profile/v2.ts`):** a template declares any number of sections, each with a kind (Studio's list `adi.section-kinds.v1`: task, facts, inputs, tools, rules, sop, procedure, constraints, handoffs, output, cases, rubric, safety, profile, provenance) and a level (template, project, task), plus its declared scale, grader kinds, output contract and handoffs. It arrives as the `profile` of Studio's golden pack, exactly like an S1–S8 form; S1–S8 forms (`v1`, KYC) are unchanged. Registration refuses a layout it can't run, in plain words (two SOP libraries, a task SOP section without a project one, a rubric without a declared scale, a kind with no screen and no fields, a title that isn't a required text field). A field may carry an E-009 role (metadata only).
- **Built-in screens per kind:** project level: rules (the Policy page), sop (the SOP library), profile (bank profiles), inputs (the Environment and data binding), rubric (defaults). Any other kind is filled through its declared fields, rendered generically, so a new template needs no code; only a new kind does.
- **The project's Setup tab** (shown only for a v2 form): one tab per project-level section in the template's order, and **Project readiness** across them; task submission waits for it. `GET /projects/:id/setup`.
- **Every save is a new, immutable version; a person confirms the newest** (PM or Admin, `ProjectContentApproval`). Bank profiles (`ProjectProfile`, contracts-e022 §6 body: entity, jurisdiction, currency, IANA time zone, calendar, queues with backups and acknowledgement targets, internal due times, delegated authority, source hierarchy; durations in minutes, hours, business hours or business days). Other sections' content (`ProjectSectionContent`). All new tables are append-only in the database.
- **SOPs** are policy documents with `libraryKind = sop` and an SOP id (INV-01), uploaded as a file or text, versioned by id, approved newest-first by the PM or Admin, and kept out of the rule extraction's Documents. **Primary or conditional is chosen per task, never in the library** (owner: "SOPs are bank specific").
- **The library revision carries the approved SOPs** (newest approved version, with its text and text SHA-256) in `sops[]`, format `adi.utility.policy-library.v1.2`, written only when a project has approved SOPs. A library without SOPs keeps v1.1 and its exact bytes, so KYC's published revisions (r4) cannot move.
- Help: `PROJECT_SETUP_HELP` (every new term) is in the Support Bot's staff pack (help/3.9).

## D-141: task forms built from the template's task-level sections (E-021 §3.5 step 4; 30 Nov 2026)
- **One task = one scenario**, written in the template's task-level sections in its order (SME app, `SectionsEditor`), with one screen and one check set per kind (`taskProblemsV2`): fields (any kind with declared fields); facts (the bank profile, pinned to its confirmed version); sop (one primary and the conditional SOPs, from the published revision); procedure (decision points: step → rule → conditional SOP → what to record); cases (per case: the base fixture from the bound dataset, the change, the case clock, the hidden expected outcome — decision against the output contract, evidence ids, final state, ordered tool events — critical controls, and the scripted tool outcomes); rubric (criteria in the declared scale: count, points each, total, award, grader kind; pass mark; critical failures).
- **What a task links to** (`taskContextV2`): the newest published library revision's SOPs and rules, the newest confirmed profiles, the confirmed dataset binding with the fixture ids Studio sent, the confirmed rubric defaults, and readiness.
- **Saving** checks only the shape (this form, its task sections); **Check and Submit** run every kind's checks, and Submit waits for the project's readiness. The S1–S8 checks (coverage, definitions, profile, graph, bound rules, Anvil spec, step tools, rubric and suggestion checks) don't apply to a v2 task; drafting, consent and authorship checks still do.
- **View as agent** (`agentViewV2`) shows exactly what the agent gets, under the template's titles: agent-visible fields, the designer's template-level content, the SOP links and decision points. Never the cases, their keys, the rubric or private fields; it says what is left out.

## D-142: per-project export target, the v2 export as content envelopes, the content API, and the move by kind (E-021 §3.5 step 6 and "Move to the newer version"; E-022 §0.3, §7–§9; 30 Nov 2026)
- **Each project's own RL Gym workspace** (`ProjectExportTarget`, append-only; PM or Admin on the Benchmark tab). It applies to every project, KYC included, but only when set: a project without one exports to the configured workspace exactly as before. Each export records the workspace it went to.
- **A v2 project exports `rlgym.project-export.v2`:** each approved task as three content envelopes (`adi.content.v1`, owner `authoring`, JCS SHA-256 of the body, approval): `task` (agent-visible content by section in the template's order, primary and conditional SOPs, decision points, facts and the bank profile), `task_cases` (base fixture, change, clock, hidden expected outcome with ordered tool events, critical controls, scripted outcomes) and `rubric` (criteria, pass mark, critical failures, declared scale); plus the pinned library revision, bank profile, environment and dataset. KYC keeps `rlgym.project-export.v1` unchanged.
- **Bodies come only from immutable rows** (the approved record, the form by id, the versions in force at the approval time), so an envelope's hash never changes once issued. A task that no longer passes its checks against the project as it is now (for example an SOP it links was withdrawn) is not sent, with the reason. Shape sent to the RL Gym session for confirmation; the body follows its answer.
- **The content API** (`GET /content/{type}/{id}/versions[/{v}]`, `GET /content/by-hash/{sha}`): library_revision, profile, task, task_cases and rubric, read-only, with the service (ANVIL) keys, client-scoped.
- **Move to the newer version (PM or Admin, Setup tab)** for a v2 form: content moves by section key and kind (unchanged and changed sections carry; new ones start empty and the readiness or each task's Submit waits for them; removed ones are kept read-only in each draft's `retired`). It waits while tasks are in review; approved records and exports never change. The S1–S8 move (Admin, same use case) is unchanged.
- **The reviewer reads a v2 task by kind** on the task review page, with hidden sections marked and "What the agent sees".
- Help: `TASK_SECTIONS_HELP` (SME and staff packs) and `PROJECT_EXPORT_HELP` (staff), help/3.10.

## D-143: edge-case requests to Studio and dataset versions from Studio (E-022 §3, contracts-e022 §4 and §13 with R3; 30 Nov 2026)
- **The SME asks Studio for a missing case** from a v2 task's Test cases section (`POST /me/tasks/:id/edge-case-requests`). It goes straight to Studio's inbox as `edge_case_request` (contracts-e022 §13: task, template, dataset, project, what is wanted, an instance, the case hint), with the request id as the idempotency key. The same request twice is not sent twice. Every attempt is kept (`EdgeCaseRequest`, append-only). The PM sees each one on the Benchmark tab and can send again one that didn't reach Studio. Chosen over the SME-needs triage because E-022 asks for "an API call, not a message between people".
- **Studio pushes new dataset versions** (`POST /integrations/studio/dataset-versions`, service key): the dataset_version envelope (manifest with case ids, no rows), re-hashed on arrival (HASH_MISMATCH otherwise), append-only (a changed body for a known version is a conflict). They are offered on the project's Environment and data tab; binding stays the PM's step.
- **Help** rewritten in plain banking words for SMEs (no system words) and checked against the offline bot's real questions (help/3.11).

## D-144: the rule check uses the package for the project's own fact catalog (E-012 §3.4, made generic; 30 Nov 2026)
- **Before:** every project was checked, and its drafts auto-corrected, with KYC's checked-in rule-check package. An AML project would have had "India" corrected to KYC's code and its facts called unknown against KYC's catalog.
- **Options:** (A) one KYC package for all; (B) the package whose catalog is the project's own; without one, a package made from the project's catalog with no value codes; without a catalog, no package. **Pick: B.**
- **KYC is unchanged:** its projects' catalog is `kyc-judgment-openenv.facts@1`, so they get the same Studio package (same hash, same verdicts). Checked against the copy of 605fed3e: 676 rule versions, 18 using country facts, none affected.
- **Another catalog** gets a package made from it (`project:<catalog id>`, publisher `project`, no value codes): its own facts, enum values and number types are checked; no value is ever "corrected" to another dataset's code.
- **No catalog:** no package. The checks that need none still run (in-force date, library details, a condition that can never be true); the PM is told once, on the panel, to load the catalog.
- **The country-or-state question** (KYC: residency "CA" where the rule meant California) is asked only when the package itself holds a second code system with that value (KYC: governing_state's state codes). An India project's "IN" is India, never a question about Indiana. Studio is asked to mark code systems in the package so the facts and words come from it.

## D-145: a profile is always the operating profile; a profile section's fields say which parts the agent sees (contracts-e022 §6; 30 Nov 2026)
- **Changed from my design note D17 B** (a template's declared fields as a different profile shape): the agreed contract (§6) has one profile body, the operating profile the engine reads (calendar, queues, authority), and says "agent-visible parts follow the template's field visibility". A second profile shape would be a body the RL Gym and the engine can't read.
- **So:** a project-level profile section may declare fields named after the profile's parts (`name, entity, jurisdiction, currency, time_zone, calendar, queues, internal_due_times, delegated_authority, source_hierarchy`); registration refuses any other name. View as agent shows the parts declared agent-visible from the task's confirmed profile, and lists private ones as left out. A template that declares no fields shows only which profile a task uses.
- **Other per-project settings** (for example a market profile) are a project-level section with declared fields, which needs no code. If the Marketing template needs them in the RL Gym's agent view, that is a contract item (TS row), not built here.

## D-146: near-duplicates are looked for within the project for a form with sections by kind (UC1's two projects; 30 Nov 2026)
- **Found by the UC1 test** (one template version, Next Bank India and Next Bank US): the same scenario approved in the India project was flagged as a duplicate of the US one, because the search covered every project of the template's lineage. That is a step assuming one project per template.
- **Options:** (A) keep the lineage-wide search and have reviewers confirm "distinct" for every cross-bank task; (B) add the bank to the compared text (the texts stay near-identical, so it still flags); (C) for a v2 form, compare within the project, since each project is its own benchmark context with its own profile, library and dataset. **Pick: C.** S1–S8 templates (KYC) keep the lineage-wide search.

## D-147: a PM or Admin can correct an approved task built from a form with sections by kind (30 Nov 2026)
- **Gap found:** the correction request accepted only S1–S8 section names, and its shape check was the S1–S8 one, so an approved v2 task could not be corrected without sending it back.
- **Now:** the section may be a task-level section key of the task's form; the shape check is the form's own; every check runs on the corrected task (the kind checks at the approval stage, with who can fix each problem); the correction approves a new revision, which gets its own pins and envelopes. The earlier record is kept.

## D-148: a v2 template's tools must be described by its execution part, and its worked examples must be complete tasks (30 Nov 2026)
- The tools a v2 form declares (its template-level tools sections) must each have schemas in the proposal's execution part (`TP_TOOL_SCHEMA_MISSING`), as S3's tools must for S1–S8; otherwise a case naming the tool could never run.
- A v2 golden pack's worked examples are checked like a task: the form's shape and every check that needs no project (the project's library, profiles and dataset are checked when a task is written in a project). An incomplete example is refused (`TP_EXAMPLE_INVALID`).

## D-149: hardening of the E-021 and E-022 build after my own review (30 Nov 2026)
The owner asked for no shortcuts. My review of stages 1–5 found these; each is replaced, with tests. It supersedes the parts of D-141 and D-142 named below.
- **Readiness gates authoring, not Submit** (E-021 §3.5 step 3; D-141 said Submit). An SME's save is refused with `PROJECT_NOT_READY` and what is still needed; nothing written is lost.
- **Pins written at approval** into the approved record (`output.pins`: library revision, profile, environment, dataset), after the approval checks against the same state, instead of inferring them from times later.
- **Envelopes issued at approval** (`ContentEnvelope`, append-only: task, task_cases and rubric, version = the task's approval count) and exported unchanged, so each part's hash is the one the content API serves. By-hash reads stored rows (envelopes, library revisions, profiles), earliest first, with no scanning.
- **Approval runs the kind checks with an owner per problem** (author, PM, template): the author's problems send the task back with them; a PM's or Studio's problem stops the approval with a plain message. The S1–S8 package checks don't apply to a v2 task.
- **Export checks each task against its own pins** (D-142 said "against the project as it is now"). A newer library revision the task no longer matches is a warning (`LIBRARY_DRIFT`), not a refusal; a record without pins or envelopes is not sent (`NOT_ISSUED`). The template block is the RL Gym's (its activation id and version, spec hash, Authoring's template id, version and form id).
- **Move to the newer version also carries approved tasks:** each goes back for approval (a person approves the carried revision) or, when the new version needs more from it, back to its author with the reasons. The PM sees which before moving. Records and earlier exports never change.
- **Checks by kind, generic:** the expected decision only when the template's output contract declares one (and from its list); tool events and scripted responses must name the template's declared tools; case ids unique without regard to case; the fixture from the project's dataset, in a version Studio sent, with Studio's per-case fingerprint required at approval; anchored criteria with exactly three levels, the top at the criterion's points; critical failures with an id, words and how each is detected, the template's own all present; `weighted` dropped (no grader returns fractions).
- **The environment** must be the template's own (its family, any released version).
- **UC1's two projects** proven in one test: one template version, Next Bank India and Next Bank US, each with its own profile, SOPs, rules and dataset, the same environment version, approved through the review route and exported separately. Apart from D-146, no step assumes one project per template.

## D-150: PolicyQuestionAnswer's UPDATE and DELETE are revoked from the application role (append-only, non-negotiable; 30 Nov 2026)
- **Pre-existing gap**, found by a fresh test database: `PolicyQuestionAnswer` (added before 30 Nov) has the append-only trigger, but was missing from the list the application role's grants are revoked from. The trigger still refused changes; the grant was the missing second guard.
- **Fixed in its own commit:** the table is on the list, and the test now takes the list from `grant-app-role` and checks it is exactly the tables with the trigger, so a new append-only table can't be missed again.

## D-151: the screens follow the hardened rules, and both reviewers read a v2 task by kind (E-021; 30 Nov 2026)
- **SME task form:** read-only until the project's setup is finished (it says so; nothing is saved meanwhile). A fixture is chosen from a dataset version Studio sent (the bound one first). Tool events and scripted outcomes offer the template's declared tools, and are left out when it declares none. The expected decision appears only when the template's output declares one. An anchored scale shows three levels per criterion. Critical failures are rows with an id, words and how each is detected; the template's own come first and can't be changed or removed. A failing check on Submit is named by the section's own title.
- **PM's screens:** working hours on a profile (needed when a target counts business hours); the template's own environment shown, not typed; the template's critical failures by id; the move panel lists each approved task and whether it goes back for approval or back to its author, with the reasons, before moving.
- **Reviewers:** the console's read view now lives in the shared UI package (`@praxis/shared/ui/sections-read-view`), so the SME app's expert reviewer (the SME, expert, PM route) reads a v2 task by kind too (before, a v2 task showed as raw JSON there), with one comment box per task section. Both pages' "What the agent sees" uses the project's SOPs and every confirmed profile version, so the reviewer sees the profile parts the agent gets, at the version the task names.

## D-152: aligned with contracts-e022 draft 3 and the RL Gym's import (30 Nov 2026)
- **Project settings reach the agent** (RL Gym's question 4): the export carried no project-level section content, so the RL Gym would block every task of a template whose project section has agent-visible fields. Options: (A) carry it in the task envelope; (B) refuse such sections at registration; (C) leave the block. **Pick: A**, agreed with the RL Gym and built on both sides: the task body's `project_sections [{key, title, kind, version, values}]`, every project-level section without a built-in screen that declares an agent-visible field, at the version confirmed at approval, values limited to those fields (possibly none filled in). View as agent and both reviewers show them. B would have needed code later if UC1's template has such a section.
- **Case clock:** a real local date and time without a time zone (the profile's zone applies); refused when the template has no profile. 30 February and 24:00 are refused (a date that doesn't round-trip).
- **Bank entity (Studio's P1):** the profile's entity takes Studio's code pattern; each case's fixture must belong to the task profile's entity when Studio's manifest says whose it is (`cases[].entity`). The SME's fixture list shows only that entity's fixtures. One dataset can serve both banks.
- **SOPs (P5, my call):** the primary SOP's text reaches the agent in full; conditional SOPs by id, version and title with the decision points that lead to them. A conditional SOP no decision point leads to is refused at Check (its "applies when" would be unknown).
- **Tools section:** kept in the shape Authoring built (draft 3 adopted it). **`config_ref`** removed from rubrics (draft 3 §9; the RL Gym blocks it).

## D-153: fixes from an independent review of D-140 to D-151 (30 Nov 2026)
A review by a separate agent, not anchored on mine, found these; each is fixed with a test.
- **KYC's rule check after a catalog edit:** a project's stored catalog carries the project's own save counter as its version, so matching Studio's package by `id@version` lost KYC's package after any edit. Now: the package for the catalog the template binds (`policy_bindings.fact_catalog`, Studio's id and version), else the one for the stored catalog's id. A KYC project keeps Studio's package after an edit, and before it loads its own copy.
- **Held tasks:** a v2 task waiting for a new case kind is not sent, as in v1.
- **Export workspaces:** a PM picks among the workspaces the deployment exports to (`RLGYM_WORKSPACE` plus `RLGYM_WORKSPACES`); any other is refused, and an export to a target no longer on the list stops with a plain message. Every export is signed with Authoring's one key, so typing another team's workspace was a real gap.
- **Readiness:** a section is done when it has something tasks can use (a published revision, a confirmed version). A newer version waiting for the PM is shown as pending and never closes authoring; tasks keep the confirmed one. (Before, any PM edit locked every SME out.)
- **Approval and pins:** approval of a v2 task takes the project's library lock (the publish takes it too), so the checks and the pins see the same revision.
- **Move:** a draft is carried only at the revision read (an author's save in between stops the move instead of being overwritten), and each carried draft is audited.
- **Hidden sections:** declared fields on the cases and rubric sections are kept under `values`, editable, shown to reviewers, and never sent to the agent.
- **Content API:** by-hash responses are `private` (each client's own); a library revision's approval role is the publisher's at publish time (`PolicyLibraryExport.published_role`, additive).
- **Admin dataset correction:** refused for a v2 record (it is corrected on its task page, where every check runs).
- Not changed: concurrent saves already answer 409 (the global unique-key handler), not 500. By-hash may return another task's envelope with an identical body (documented in the content API).

## D-154: Studio's settlement of draft 3: authority and code systems (30 Nov 2026)
- **`authority: [{operationId, reason}]`** (top-level in `praxis.template_profile.v2`): the operations the template's role may not perform. Registration refuses an operation that isn't a declared tool, or one listed twice. In cases, such an operation is never scripted (the environment refuses it first) and, as an expected event, its result is `denied`.
- **Code systems in rule-check packages** (`value_codes[].code_system`: `iso3166-1-alpha2`, `usps-state`, `iso3166-2`, `iso4217`; any other refused): with them, the country-or-state question is asked only when the package has a US-state fact, in the catalog's words. KYC's package has none and keeps its question unchanged.

## D-155: Studio's dataset-version push, as agreed for per-case fingerprints (contracts-e022 §0, §4; 30 Nov 2026)
- **The envelope is the request body.** Its `id` is the dataset's name in Studio, the alias projects bind; it follows the shared content id rule (`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`, capitals allowed). Authoring's alias was lower case only, up to 100 characters, and the project's binding now takes the same rule.
- **Checked on arrival:** only approved content (`approval.state`); `body_schema` when sent; `case_ids` unique; `cases[]` (per case: its dataset_case envelope's hash, bank entity and variant) only for listed case ids, once each. The body is re-hashed; a change to a known version is refused (a change is a new version); the same push again is a no-op (200, `received: "already"`).

## D-156: a task in the template's own sections has one editor, and the authorship agreement applies (found by the e2e run; 30 Nov 2026)
- **Found:** a real project always has an authoring experience (Classic, Chatbot or both). The SME's task page then opened the S1–S8 Chatbot view for a v2 task, a Chatbot-only project refused its form saves, and Submit required the human-authorship agreement, which the sections editor never asked for. My API tests had cleared the experience, which hid all three.
- **Now:** a v2 task opens the sections editor only (no Classic or Chatbot view, no S1–S8 extras), after the human-authorship agreement when the project asks for it; its saves aren't refused for the experience; the Submit panel confirms authorship for the revision, as in Classic. The API tests now keep the project's experience and go through the agreement and the confirmation, as an SME does on screen.

## D-157: the environment's fact catalog keeps Studio's identity; rule-check packages are files (Studio's G5; 30 Nov 2026)
- **Found while answering Studio:** the library revision names its catalog as `<id>@<version>` and the environment (and the RL Gym's admission) checks it equals the environment's catalog version (G5). A PM's edit of the environment's catalog re-stamped its version with the project's own save counter (`@1` → `@2`), so the library would have failed G5 after any edit, KYC's included.
- **Now:** a catalog owned by the environment (`environment_version`) keeps Studio's id and version on every save; the project's saves are counted on the stored row. A project-scope catalog (the project's own) keeps counting its saves as its version. India and US projects of one template carry the same catalog in their libraries, as one environment version needs.
- **AML (agreed with Studio):** one AML catalog per canonical model version, named in the template's `policy_bindings.fact_catalog` (with its `facts` list), so every project builds its catalog from it. Studio's AML rule-check package is keyed to that id; every package file in `check-package/` is loaded (hash-checked), so adding it is a file, not code.

## D-158: a template with SOPs needs a rules section; a second form shape proves the path (30 Nov 2026)
- **Found while writing a test for a second form shape:** SOPs reach tasks only through the project's published library revision, and the library contract publishes a revision only with an approved rule and a fact catalog (`buildPolicyLibrary`). A form with a project-level `sop` section but no project-level `rules` section passed upload, but its project could never publish that revision, so the SOPs section never passed and task authoring never opened. No message said why.
- **Options:**
  - (a) Refuse such a form at upload, with a plain reason owned by the template designer. Pros: fails at the first step; no contract changes; KYC's library path untouched; every AML template (UC1–UC4) has rules, so nothing changes for them. Cons: a future domain with SOPs and no rules has to wait for (b).
  - (b) Publish a revision with SOPs and no rules when the template has no rules section. Pros: any section combination works in Authoring. Cons: sends `rules: []` and possibly no fact catalog, outside the library contract Studio and the RL Gym agreed (C1, v1.2); their parsers and Studio's G5 check may refuse it; this changes another system's behaviour without its agreement.
  - (c) Leave it. Rejected: a project that can never be ready, with no message.
- **Pick (a).** `checkProfileV2` refuses a project-level `sop` section without a project-level `rules` section: "SOPs are published in the project's library revision together with its approved rules, so a project-level "sop" section needs a project-level "rules" section". The v2 schema note for Studio says so. (b) would be a joint contract change with Studio and the RL Gym, only when a domain needs it.
- **Stored forms:** the same check runs when stored forms are loaded (at start and every minute). A form that fails is not loaded. The worker names it in a warning; the API's own load drops the list today (a gap that predates this build, listed as a follow-up). No v2 form is stored outside test databases (this branch is not deployed), and every one there has a rules section, so nothing is left without its form. A later form rule must first check the forms already stored, or apply at upload only.
- **The second form shape** (TEST, UC4-like, `e021-export-move.test.ts` and the SME editor test): no profile, no facts, no tools, no decision points, no handoffs, no decision in the output; an anchored scale; a multi-agent template; a task section of another kind (`output`) with a pick list and a multi-select; a project setting with only private fields; a declared field on the cases section. It goes through the same routes as UC2: upload, Studio's dataset push, setup and readiness, SME authoring, PM approval, envelopes and export. Every body is checked whole. Nothing else needed a change: the export says `multi_agent`, the task has no profile and no decision points, the cases carry no decision, events, scripts or clock, the rubric is anchored at three levels, the pins name no profile, and the private setting and the cases' own field never reach the agent.

## D-159: a v2 template's execution part carries no evaluator mapping and no federal policies (Studio's question; 30 Nov 2026)
- **Asked by Studio** (template v2 built in Studio, `1b82ebf`): the joint-proposal check required a non-empty `execution.evaluators` (criterion to capability) for every form. Under `anvil.template-execution.v2` it also required non-empty `execution.federalPolicies`, unless a policy library was bound. A v2 AML template has neither: each task's rubric criteria are its own and the RL Gym grades them with evaluator versions bound per criterion (contracts-e022 §9, §10), and its rules and SOPs are each project's own library.
- **Checked in the code:** nothing reads either one for a v2 form.
  - The evaluator mapping is read only by the S1–S8 task checks (`jointSpecChecks`, which never run for a v2 task) and the S1–S8 package export.
  - Federal policies are read only by the S1–S8 rubric sources and the KYC v8 job.
- **Options:**
  - (a) Keep requiring them. Rejected: Studio would have to invent content that nothing reads.
  - (b) Accept them when sent and ignore them. Cons: content another app sends, believing it is used, would vanish without a word; and the stored spec, which Studio and the RL Gym hash, would carry a mapping that means nothing.
  - (c) For a v2 form, require neither: accept an empty list or none at all, and refuse a non-empty one with the reason. Pros: nothing invented, nothing silently ignored, and the same approach as D-158 (fail early, plainly). Cons: none for AML; a future need would be a contract change.
- **Pick (c).** An S1–S8 form (KYC, Marketing) is unchanged: the mapping is required, and execution v2 needs federal policies or a policy library binding.
- **Also tested now:** a v2 template proposed on the joint route rather than uploaded by an Admin. It is stored exactly as received, published and qualified by the joint hash. Its own environment is enforced (`execution.environments[0].environment_key`), and it is authored, approved and exported. The earlier tests used Admin-uploaded packs only, which carry no execution part.
- **Still required of a v2 template's execution part:**
  - `schema_version` (anvil.template-execution.v1, v2 or v3);
  - `paid_calls: false`;
  - `output_schema` (an object schema);
  - an entry with schemas for each tool its tools section offers (`TP_TOOL_SCHEMA_MISSING`).
  `policy_bindings` stays optional for the check, but an AML template names its fact catalog there (D-157): each project's catalog and its rule-check package come from it.

## D-160: test cases in the shapes the RL Gym's graders read (found by Studio; contracts-e022 §8; 30 Nov 2026)
- **Found by Studio:** three parts of a task's test cases did not match contracts-e022 §8, which the RL Gym's import and graders follow. As built, every AML case that expected a tool event or a record state would have been refused at import.
  - `expected.events[].result` was a word ("accepted"); §8 makes it a subset of the call's output, an object.
  - `expected.state[].match` was text ("case_id=INV-101"); the state grader matches it as a subset of exactly one record, an object.
  - `expected.critical_controls` were free text; §8 has `{id, text}`, joined to the rubric's critical failures. The RL Gym imported strings, but nothing read them.
- **Added at the RL Gym's request:** `expected.rules[]`, the ids of the rules and SOPs that apply to the case, for its `rules_cited` grader. Studio adds it to §8. Without it, a rules_cited criterion is blocked on every case.
- **Options for the result:**
  - (a) an object, a subset of the call's output. Picked.
  - (b) keep a word and map it to `{status: word}` at export. Rejected: a call's output fields differ by tool (a handoff channel answers `receipt_status`), so a word can't say which field it is.
- **Now:**
  - **Result:** optional; without it only the call is checked. A refused operation's result is `{status: "denied"}`, a subset of the refusal `{status, reason, recorded}`.
  - **Record:** found by an object of its fields.
  - **Critical controls:** a case ticks the rubric's critical failures it tests, and they go as `{id, text}`, the text from the rubric. Every rubric control is still graded on every case (agreed with the RL Gym). The RL Gym shows a control a case doesn't list, and whose key part the case lacks, as "not exercised by this case".
  - **`rules`:** rule or SOP ids of the task's library revision, each listed once. It is required on every case when the rubric grades a criterion or a critical failure with rules_cited, and optional otherwise. An empty list means "none applies"; the RL Gym's grader reads it as "expects no citations".
- **Screens:**
  - **The case card:** the result and the record's match are entered as fields (JSON, like the arguments and record fields), the controls as ticks of the rubric's critical failures, and the rules as ticks of the library's rules and SOPs with an explicit "none applies".
  - **The JSON boxes** are now keyed by content. Before, after a row was removed, a box could show a removed row's value and, on leaving it, save that value into the wrong row.
  - **The read views and help** (help/3.13) show and explain the new shapes.
- **Unchanged:** the decision, evidence ids, arguments and scripts. KYC (S1–S8 forms) is untouched.

## D-161: a test project is chosen on the New project screen, once, at creation (the UC2–UC4 rehearsal; 30 Nov 2026)
- **Found by the rehearsal, before its first step:** the RL Gym asked for the rehearsal's exports as `test_only: true`, one test project per use case. Only a script job could mark a project test-only. No screen could, and setting it in the database would skip the audit.
- **Options:**
  - (a) a "Test project" choice on the New project screen, set when the project is created and never changed after. Picked. It is the PM's decision at the moment it matters, it is audited with the creation, and it matches the RL Gym, which keeps a project's test label once it has seen it.
  - (b) a choice that can still be changed while the project is a draft. Rejected: nothing is exported from a draft, so it would be safe, but it adds a second moment and a rule for when it stops. A PM who chose wrong makes a new draft.
  - (c) an Admin-only action or job. Rejected: the rehearsal must run from the screens, and a PM runs these projects.
  - (d) every project on a TEST template becomes a test project. Rejected for now: Studio's releases carry no test marker Forge can read, and a real template can need a test project too (the KYC Judgment test project did). It can be added later as a default on top of (a).
- **Now:**
  - **New project, Basics:** a tick box, "This is a test project, for rehearsals and checks only", unticked by default. It says what it does and that it can't be changed after the first save, which creates the project. After that, Basics shows the choice read-only. The review step lists it.
  - **API:** `POST /projects` takes `testOnly` (default false), and the `project.created` audit records it. `PATCH /projects/{id}` may resend the same value (the whole form), but a different value is refused with 409 `TEST_PROJECT_FIXED`. Every project read shows `testOnly`.
  - **Badge:** a Test badge in the project header and the projects list.
  - **Help:** help/3.14 explains the choice.
- **What it changes:** only the export. A test project's exports carry `test_only: true` (as since 25 Nov), so the RL Gym labels them TEST and never puts them on a leaderboard. Staffing, tasks, reviews and approvals work as in any project.
- **Unchanged:** every existing project, KYC project f66dbf90 among them, and the job that makes the KYC Judgment test project. No migration: the column exists since 25 Nov.

## D-162: the environment’s fact catalog loads with no facts; a catalog name that can’t be read is refused (the UC2–UC4 rehearsal; 1 Dec 2026)
- **Found while preparing the rehearsal:** Studio’s AML TEST templates (UC2–UC4) bind `policy_bindings = {fact_catalog: "aml-test.facts@1", facts: []}`: their rules have no conditions, so they bind no facts. Every TEST environment spec names the same catalog (`input.library.fact_catalog_version`), and the RL Gym’s admission and Studio’s engine check that each library revision names it exactly (G5).
  - "Load the environment’s fact catalog" refused such a template ("does not bind any policy facts yet"). A project can’t publish a library revision without a catalog (D-158), so none of the six rehearsal projects could have published one.
  - Separately, a catalog name Authoring couldn’t read (anything but `<id>@<version>`, a full-width ＠ included) was replaced, without a word, by a project-scope catalog `project.facts@1`, whose library the environment refuses at every reset.
- **Options:**
  - (a) Load the environment’s catalog under its name even with no facts; refuse a name that can’t be read, saying why. Pros: Studio’s TEST templates work as designed, with no Studio change; the name the environment checks is kept; one function and one route; a wrong name shows on the Policies screen, before any rule work. Cons: a catalog with no facts allows only rules without conditions (a condition naming a fact fails the checks, as before); a template that forgot its facts now loads an empty catalog instead of being refused, which the screen says ("It has no facts…").
  - (b) Studio adds a fact list on its Tools tab, so the TEST templates bind facts no rule uses. Pros: no Authoring change. Cons: Studio builds a screen for unused facts; bound facts move the projects to the review-queue approval route (D-091); the release waits for it.
  - (c) The PM types the catalog as JSON in the clause panel (owner `environment_version`). Pros: no code. Cons: a technical step the rehearsal must report as a gap; one wrong character fails G5.
  - (d) A project-scope catalog. Refused at every reset (G5), so not an option.
- **Picked (a).**
- **Now:**
  - **Load:** a binding that names the environment’s catalog loads it under that exact name (owner `environment_version`), also with `facts: []`. The catalog is empty only when the template binds an empty list; a list whose entries were all unreadable gives nothing to start from, as before.
  - **Refused:** a name that isn’t `<id>@<version>` gets 422 `TEMPLATE_CATALOG_UNREADABLE`, with the name and, when there is one, the first character that isn’t plain ASCII (a full-width ＠ looks like @ on screen). Nothing is saved, and no project-scope catalog takes its place.
  - **Audit and answer:** the `policy.fact_catalog_saved` audit and the answer name the catalog (`aml-test.facts@1`).
  - **Screen:** Library setup says "It has no facts, so the rules here have no conditions." for a loaded catalog with none.
- **Unchanged:** facts with no name give a project-scope catalog; no bindings give nothing to start from; a project that already has a catalog is untouched (loading is refused once it has one), KYC project f66dbf90 among them. The approval route stays as in D-091: with no bound facts, rules are approved with the Apply tick. No migration.
- **Also found:** Authoring’s rule ids carry an `R-` prefix, so a rule keyed `AML-TEST-ESC-01` is `R-AML-TEST-ESC-01` in the revision. The worked examples’ TEST rule ids need no change: a template’s own examples are checked without a project, so not against any library.

## D-163: a rule can be added by hand on the Policy page; a saved setup section can be confirmed at once (the UC2–UC4 rehearsal; 1 Dec 2026)
- **Found by the rehearsal, as the TEST PM, on screens:**
  - **R-9:** no screen added a rule by hand. The API has had the route since 9 Nov (`POST /projects/{id}/policy/rules`, origin "manual"), but no screen called it. The extraction panel’s hint, "you can still add rules by hand from pasted text", promised a screen that never existed. So a PM’s only way to a rule was extraction: a paid service, which makes its own rule keys. The coordinator’s rule (25 Nov) is that a PM never needs API calls.
  - **R-8:** after saving Environment and data, Confirm stayed disabled until the page was reloaded. The form compared its state with the saved version as JSON text, and the database keeps keys in its own order (`dataset` before `environment`). A saved version’s problems, which also disable Confirm, were never shown.
- **Options (R-9):**
  - (a) An "Add a rule by hand" form beside extraction: a document, an optional rule key, a title, the kind of rule and the words quoted from the document; "applies always" by default. The rule starts as a draft, exactly like an extracted candidate, and the rule’s page and the usual approval do the rest. Pros: no new route; no AI and no cost; keys as the PM chooses; one approval path. Cons: one more form on a long page.
  - (b) Use extraction for every document. Pros: no code. Cons: a paid call for a four-line document; no say over keys; the rehearsal’s own rule ids (R-AML-TEST-…) could not be kept.
  - (c) Rules from a pasted list, one per line. Pros: fast for many rules. Cons: no quote checked against a document; a second way of making rules.
- **Picked (a).**
- **Options (R-8):** (a) compare key-order-free (JCS); (b) rebuild the form from the saved version after each save; (c) keep it and say "reload". **Picked (a)**, plus the saved version’s problems shown above the buttons when they block Confirm.
- **Now:**
  - **Policy page, both layouts:** "Add a rule by hand", beside extraction.
    - It sends the smallest request the route takes: title, the quoted words (also the source citation), the kind of rule, and, for "applies always", a universal scope with condition null.
    - The quote is checked against the document; one the document lacks leaves the rule in Needs definition, as for any candidate.
    - Unticking "applies always" leaves the scope and condition for the rule’s page.
    - The hint now points to the form. Help 3.15 explains it.
  - **Setup sections:** the form and the saved version are compared key-order-free, so Confirm is enabled right after Save. A saved version that can’t be confirmed lists why.
- **Unchanged:** the route, approval (the Apply tick or the review queue, D-091), extraction, and every existing rule and project. No migration.
- **Also fixed (R-12, found on the live form the same night):** the form read its document choice once, when first shown. A document pasted on the same visit then showed in the select, but the form sent none ("Choose the document the rule comes from."), and with one option it could not be re-chosen until a reload. Now the form sends the document the select shows: the chosen one while it is listed, otherwise the first.

## D-164: "Run checks" still shows the task's own checks when the duplicate check is down; Submit still waits (the UC2–UC4 rehearsal; 1 Dec 2026)
- **Found by the rehearsal, as the TEST SME, on screens (R-13):** on UC2 India's finished task, "Run checks" said only "Could not run the checks. Try again." The cause was in the service log: the duplicate check's embedding call (Vertex) failed to get a token, because the Google sign-in the local stack uses had expired (`invalid_grant`, re-authentication required). The task's own checks, which need no model, were lost with it, and nothing on screen said why.
- **What already holds, and stays:** Submit waits for the duplicate check by design ("Every authored task is compared before review; if the embedding service is down, submission waits"), with a clear message (503 `SIMILARITY_UNAVAILABLE`).
- **Options:**
  - (a) "Run checks" returns the task's own checks and data flags as usual, no similar tasks, and a plain note that the duplicate check is unavailable and that submitting waits for it. The reason goes to the service log only. Pros: the author can still fix every other problem while the service is down; the note says why and what happens next; no rule changes. Cons: one more optional field in the check's response (`similarityUnavailable`), read by two screens.
  - (b) "Run checks" answers 503 `SIMILARITY_UNAVAILABLE`, like Submit. Pros: the smallest change, consistent with Submit. Cons: the author still sees none of the task's own checks until the service is back.
  - (c) Leave it. Cons: a generic failure that hides both the cause and the checks.
- **Picked (a).**
- **Now:**
  - **API:** the check route catches a failed embedding call, logs its reason (the error's message only) with the task id, and returns `{checks, flags, similar: [], similarityUnavailable}`. A working call is unchanged and never carries the field.
  - **SME app:** "Run checks" shows the note as a status message under the checks; the older conversation workbench's similarity review shows it instead of "0 nearby case(s)". A failed check now shows the service's reason when it names one (a rate limit, say); an unexpected failure keeps "Could not run the checks. Try again."
- **Unchanged:** Submit, the duplicate check itself, what is recorded on submit, and every task. No migration.
- **Not a code matter (for the owner):** the local stack's Vertex calls need the owner's Google sign-in renewed (`gcloud auth application-default login`). Until then, no task on the local stack can be submitted.
\n
## D-165: each content type is labelled with its agreed body major; library_revision is v2 (the UC2–UC4 rehearsal's first export; 1 Dec 2026)
- **Found by the rehearsal (R-17):** the first TEST export (UC2 India, `exp-6da6afd385b3e90f`) was refused by the RL Gym: "library_revision body schema 'urn:adi-labs:content:library_revision:v1' is not one the RL Gym reads (urn:adi-labs:content:library_revision:v2)". Nothing was imported.
- **Cause:** Authoring labelled every content type `:v1` (`bodySchemaOf`). contracts-e022 agrees each type's major: `library_revision` v2 (§5, E-012, adds SOPs); `profile`, `task`, `task_cases` and `rubric` v1 (§6–9). Studio had the same class of slip with `environment_spec` (fixed on its side the same night).
- **Options:**
  - (a) Label each type with its agreed major: `library_revision` v2, the others v1. Pros: what the contract says; the label isn't part of the body, so no hash, pin or stored envelope changes; the library revision's envelope is built when served, so every revision (the six TEST ones too) is served right at once. Cons: none found.
  - (b) Ask the RL Gym to accept v1 as well. Pros: no Authoring change. Cons: against the agreed contract; the label would mean nothing.
  - (c) Re-issue the revisions. Pros: none; the bodies are right. Cons: new revisions and pins for a label.
- **Picked (a).**
- **Now:** `BODY_MAJOR` names each type's major and `bodySchemaOf` reads it. The content API test checks all five labels.
- **Unchanged:** every body, hash and pin; the stored task, task_cases and rubric envelopes (v1, as agreed); KYC's export (v1 path). No migration.
\n
## D-166: a v2 task goes by its own title, its open slot says what to do, and its approval checklist fits its form (the UC2–UC4 rehearsal; 1 Dec 2026)
- **Found by the rehearsal (R-14), on screens:** a task in a v2 form (sections by kind) was shown everywhere as "Open slot: bring a realistic case from your own experience. Choose its coverage tags and name the edge case it tests." That is the KYC open-slot wording, on the SME's Home, Resource assignments, the Tasks list and the review page. The PM's approval checklist also required "Covers the slot's edge case, and coverage tags are accurate" and "Difficulty rating is fair". A v2 task has no coverage tags, edge case or difficulty rating, so the PM ticked them vacuously. The owner would meet this authoring UC1, and asked for it fixed (1 Dec).
- **Options (the name):**
  - (a) A written v2 task goes by its own title (`header.title`, set on save) wherever it is listed, through the one label function every list uses; before that, by its slot's brief. A v2 open slot's brief says what to do. Pros: one function, no data change; titles mean something in a list of many tasks. Cons: tasks created before it keep the old brief until written.
  - (b) Rewrite the stored briefs of existing v2 tasks. Pros: old unwritten tasks read right at once. Cons: a data change for wording, on rows that may be in use.
  - (c) Only change the brief for new projects. Pros: smallest. Cons: written tasks still go by a generic brief.
- **Picked (a).** No stored row is rewritten; the rehearsal's tasks are all written, so they show their titles.
- **Options (the checklist):**
  - (a) A v2 checklist with its own keys: realistic, correct (each case's expected outcome under the project's rules and SOPs), followsLibrary (steps and decision points follow the SOPs and name the right rules), casesSound (each case describes its fixture change and lists the controls it tests), distinct, rubricCatches. The review view sends the task's form's list and Approve checks it. Pros: every item applies to the task in front of the PM; the stored checklist's keys say what was attested. Cons: two lists to keep.
  - (b) Keep the KYC keys and relabel two items for v2. Pros: one key set. Cons: stored keys would not match what the PM attested.
  - (c) Drop the two items for v2. Pros: simplest. Cons: loses the cases and library checks a v2 task needs.
- **Picked (a).**
- **Now:** `taskLabel` prefers a v2 task's `header.title`; `ensureSlots` gives a v2 form's open slots the brief "New task: write it in the template's sections."; `checklistFor` gives a v2 task `CHECKLIST_V2`, in the review view and at Approve.
- **Unchanged:** KYC tasks (their brief, label and checklist), every stored task and review, and the staged review route (no checklist there). No migration.

## D-167: a template's critical failure carries its check; the approved rubric carries it verbatim; the SME and PM read it (R-19 (a), contracts-e022 addendum A1; 1 Dec 2026)
- **Why (R-19):** after the UC2–UC4 TEST import, the RL Gym could bind the four criteria but not the 12 critical controls (CF1 and CF2 of each project). A control was named only by its grader kind, so a bound control graded as a copy of a criterion.
- **The owner's decision:** "Both: (b) now, build (a)".
  - (b): the RL Gym binds the controls path-only for the $0 suites now.
  - (a): the template defines each control's check, and the SME and PM only read it.
- **The contract:** Studio, the RL Gym and Authoring agreed addendum A1 on 1 Dec. A1 gives the check's shape, the params vocabulary (the RL Gym's), the criterion name and the admission rule.
- **Options (where the check lives):**
  - (a) **In the template.** Studio writes it at release; Authoring carries it into each approved rubric untouched.
    - Pros: one definition per control for every task. The RL Gym admits a binding by comparing hashes. No expert writes grading rules.
    - Cons: a fixed check reaches a project only through the template's next version.
  - (b) **In each task's rubric, written by the SME.**
    - Pros: flexible per task.
    - Cons: asks the expert a technical question, and every task's checks need their own qualification.
  - (c) **In the RL Gym only, bound by control id.**
    - Pros: no Authoring change.
    - Cons: the PM approves without seeing what a control checks, and no record ties a task to the check it was approved under.
- **Picked (a),** as A1 agreed.
- **Options (controls a task adds):**
  - (a) **None when every template control has a check.** The editor offers none, the task's checks refuse one, and a new rubric doesn't take the project's extra critical failures.
    - Pros: every control of such a task can be qualified and bound.
    - Cons: an author can't add a task-specific control; it goes to Studio as a template change.
  - (b) **Allow them, graded path-only.**
    - Pros: flexible.
    - Cons: unbindable controls again, which is R-19 itself.
- **Picked (a),** as A1 §4. A template with only some controls checked keeps today's behaviour for the others.
- **Now:**
  - **Intake.** A template critical failure accepts `check {kind, params, summary}`, strict:
    - `kind` is one of the RL Gym's grader kinds that the template grades with (A1 §4). UC2–UC4 use `trace` and `field_match`; a mode in another kind, such as the RL Gym's UC1 proposal for `evidence` and `state`, needs no Authoring change;
    - `params` is a non-empty object of at most 8192 bytes of canonical JSON;
    - `summary` is 1–300 characters, kept verbatim (never trimmed).

    Authoring never reads `params`. An intake problem names the wrong field: a control given as an object no longer reports "Invalid input".
  - **At approval.** A template control with a check goes into the rubric with its check, JCS-identical to the pinned template's, and `grader {kind: check.kind, criterion: <kind>-<id in lower case>}`. The rubric's declared scale carries the checks too. Every other control goes as before.
  - **The task's checks.** A checked control needs no pick; a pick saved earlier is ignored, because the check decides. With every control checked, a control the task adds is a problem: "…cannot add its own. Remove it."
  - **Screens:**
    - The SME's rubric shows "How it is checked: …" in place of the pick.
    - With every control checked, it offers no "Add a critical failure".
    - The PM's review page and the expert reviewer's view show the same sentence.
    - The project's rubric defaults list the checks. With every control checked, they offer no extra critical failures.
  - **Help 3.17.**
- **Unchanged:**
  - every stored record and envelope (append-only). The six TEST tasks keep their path-only bindings from (b);
  - templates without checks;
  - KYC.

  No migration.
- **How the TEST projects get the checks:** only after Studio releases the next versions. Each project then uses "Move to the newer version", and its tasks go back for approval; a person approves each. Then the project exports again. Each step needs the owner's go. The six TEST tasks have only the template's CF1 and CF2, so each goes back for approval with nothing to fix (checked read-only on 1 Dec).

## D-168: the kinds `regulations` and `table` (adi.section-kinds.v2); task-level `rules` is a built-in screen (UC1, A2 §1; 1 Dec 2026)
- **Why:** the owner's brief ("Yes, brief Authoring", relayed by the coordinator) for UC1, which is designed the new way (E-029).
  - UC1's family has a regulations library and an escalation matrix as setup tabs.
  - E-027 asks for an "Applicable rules" tab.
- **Options (regulations):**
  - (a) **A kind of their own, `regulations`.**
    - Pros: kept apart from bank rules, as the owner asked on 1 Dec. One screen serves every family that has regulations.
    - Cons: the kinds list moves to v2, a contract change agreed with Studio.
  - (b) **A document-kind filter inside the rules section.**
    - Pros: no new kind.
    - Cons: Studio allows one project-level rules section, so regulations and bank rules would share it. That contradicts "separate".
- **Picked (a),** as E-029 §2 and Studio agreed.
- **Options (the table):**
  - (a) **A `table` kind.** The section's fields are the columns, and the PM's rows are the content.
    - Pros: any family's matrix works with no code (UC1's escalation matrix, a cyber severity matrix).
    - Cons: a new built-in screen.
  - (b) **The generic form with a repeated field.**
    - Pros: no new kind.
    - Cons: no search, paging or row key. A long matrix becomes one huge field.
- **Picked (a).**
- **Now:**
  - **The kinds list.** `adi.section-kinds.v2` adds `regulations` and `table`. Studio sends v2 only for a form that uses either; Authoring accepts v1 and v2, and refuses a v1 form that uses either.
  - **`regulations`:** project level only, at most one, a built-in screen. It needs a project-level `rules` section, because regulations are published in the library revision with the rules.
  - **`table`:** project level only, any number, built-in. Its fields are the columns (text, long_text, number, date, pick_list), at least one.
  - **Task-level `rules`:** a built-in screen ("Applicable rules"), at most one per form, needing a project-level `rules` section.
- **Unchanged:** v1 forms, KYC and every stored form.

## D-169: a citation's grader-only sub-fields never reach the agent (A2 §5, the RL Gym's R6; 1 Dec 2026)
- **Found by the RL Gym's A2 review (R6).** A list of policy citations reached the agent as one JSON line, text hash included.
- **The cause.** The task body (`taskBodySectionsV2`, also the source of "View as agent") filtered an item's sub-fields only when the template declared `itemFields`. A `policy_citation` field without them, such as UC1's `rules`, went whole, so the agent got:
  - the author's grader-only notes (applies to, rationale, exception);
  - the version's text hash.
- **Options:**
  - (a) **Filter by the merged item fields** (`itemFieldsOf`: the type's built-in sub-fields with the template's declared visibility).
    - Pros: the built-in defaults apply whatever the template declares; the KYC Judgment C4 pattern (declare a note visible) still works.
    - Cons: an extra key inside an item that no sub-field names is dropped.
  - (b) **Require every citation field to declare `itemFields`.**
    - Pros: explicit.
    - Cons: Studio's UC1 design declares none, and a template that forgot would still leak.
- **Picked (a).**
- **What reaches the agent by default:** rule id, version, locator and quote. The RL Gym blocks a task whose citation carries a sub-field that isn't agent-visible (its defensive rule, agreed in A2 §5).
- **Unchanged:** UC2–UC4 have no structured fields, so their exports are the same. KYC (S1–S8) uses another path.

## D-170: the tabbed SME task screen for v2 forms (E-027 §2; UC1; 1 Dec 2026)
- **Why:** the owner's direction (E-027): "arrange each section as a tab… he has a Save button", "a help icon (AI help)… instructions for each section". The coordinator's brief adds:
  - Facts fold into the Task tab as a read-only "Starting point";
  - Output is a read-only reference on Cases;
  - private fields are marked "Grader only";
  - Submit opens when every tab is complete.
- **Options (the layout):**
  - (a) **Tabs over the same sections.** The stored task JSON is unchanged; KYC keeps its workbench.
    - Pros: no data change; UC2–UC4's tasks open as before, only laid out as tabs.
    - Cons: the old stepper tests change.
  - (b) **A new page per section.**
    - Pros: deep links.
    - Cons: more routes, and autosave across pages.
- **Picked (a).**
- **Options (where the Starting point's values come from):**
  - (a) **Data:**
    - the bank is the task's profile, taken automatically when the project has one;
    - the case is the first case's base fixture;
    - the rest is Studio's per-case work item (A2 §6) once it sends it.
    - Pros: nothing typed, and it matches the data.
    - Cons: the work item waits for Studio.
  - (b) **The SME types the work item.**
    - Pros: available now.
    - Cons: it contradicts "read-only", and it can disagree with the data.
- **Picked (a).**
- **Options (Output):**
  - (a) **The answer contract is always read-only on Cases;** an output section keeps its tab while it has fields the SME writes.
    - Pros: UC2–UC4's `outcome` (a required `deliverable` the SME writes) keeps working.
    - Cons: a form whose output fields are the answer itself must declare no SME fields there (asked of Studio for UC1).
  - (b) **Output always read-only, no tab.**
    - Pros: matches the brief literally.
    - Cons: breaks UC2–UC4's tasks.
- **Picked (a).**
- **Now:**
  - **The tabs.** One tab per task-level section, in the template's order. Each has a status mark: not started, in progress, complete, or has problems (from the last Run checks, cleared when its content changes). The template's instruction sits at the top of each tab.
  - **Save and Next.** Save sits on every tab, with autosave as before, and "Next: <tab> →" moves on.
  - **Run checks and Submit** are in one row at the top of every tab. Submit is enabled when every tab is complete; the server still runs every check at Submit.
  - **"Grader only"** marks private fields and the Cases and Rubric tabs.
  - **The Starting point** is on the Task tab.
  - **Help (AI)** is in the screen's header and opens the task's Help on the open tab: the drawer names the tab and its instruction, and sends its key. The API's task help now knows a v2 form's tabs, the open tab's instruction and the library revision's rules; before, it read the S1–S8 registry and found none.
  - **Help text:** help/3.18.
- **Unchanged:**
  - the stored task JSON, the checks and the export;
  - KYC (S1–S8: its workbench, editor and Submit panel layout);
  - UC2–UC4's tasks.
- **Waiting on others:**
  - Studio's per-case work item (A2 §6);
  - UC1's output section shape (asked of Studio).
- **Later:** per-tab Suggest and Check this (E-027 §3), after the owner's open questions.
- **The owner, 1 Dec (E-027 Q1):** "Yes, tabs complete", relayed by the coordinator. Submit opens once every tab is complete; the server still runs the checks at Submit and refuses with the problems named. That is what was built.
- **Help wording:** the plain-help test forbids engineering words in SME help, "grader" among them. E-027's own label "Grader only" is on the SME's screen, so the help may quote exactly that label; the word stays refused anywhere else.

## D-171: the Applicable rules tab: a task picks published rules by identity (E-027 §6, A2 §1 and §5; UC1; 1 Dec 2026)
- **Why:** the coordinator's brief. A task-level Applicable rules screen picks published rules: their id, version, source and quote are read-only, and the author writes applicability, rationale and exceptions. Procedure's rule dropdown then offers only these rules. UC1's design declares one field: `rules`, a `policy_citation`, author_and_agent, required.
- **Options (the picker):**
  - (a) **Reuse KYC's rule picker, fed from the task's library revision.**
    - Pros: one component; the author's experience is the same as KYC's S4.
    - Cons: its words say "rule set", so it gains an optional label.
  - (b) **A new picker for v2.**
    - Pros: free design.
    - Cons: two pickers to keep.
- **Picked (a).**
- **Options (where the picker reads the library):**
  - (a) **The task's context carries the library view,** only for a form with this tab.
    - Pros: no extra route; doesn't depend on the RUBRIC_RECOMMENDATIONS_ENABLED switch that guards KYC's picker route.
    - Cons: a larger task payload for such forms.
  - (b) **KYC's `/me/tasks/:id/policy-library` route.**
    - Pros: no payload change.
    - Cons: the route is off when that switch is off, which would leave the picker with no rules.
- **Picked (a).**
- **Options (version identity):**
  - (a) **C1 identity:** the rule's integer version and its text's SHA-256, as the revision serves them (the KYC Judgment C4 pattern).
    - Pros: checkable against the pinned revision; agreed in A2 §5.
    - Cons: the field is read with declared item fields.
  - (b) **The rule version's database id.**
    - Pros: the existing default.
    - Cons: not in the revision, so the RL Gym can't check it.
- **Picked (a).**
- **Now:**
  - **The tab.** The Applicable rules tab (task-level `rules`, built in) fills each `policy_citation` field of the section, or a built-in `rules` field when it declares none. It reads the newest library revision, offered in the task's context.
  - **The checks.**
    - Each cited rule is in the revision, at that version, with that text, and is listed once.
    - The built-in sub-fields apply; the rationale is required.
    - There is no revision with rules yet: the PM publishes one.
  - **Decision points.** With the tab, a decision point's rule is one of the task's applicable rules. The dropdown offers only those, and says where to pick them when none are picked.
  - **The agent** gets each rule's id, version, locator and quote (D-169); the author's notes stay grader-only.
  - **Help text:** help/3.19.
- **Unchanged:**
  - KYC's S4 picker ("rule set", its route and switch);
  - forms without the tab (decision points offer every library rule as before);
  - the stored task JSON shape of other kinds.

## D-172: the table setup section (escalation matrix): rows under the family's columns (A2 §1, E-029 widget `table_editor`; UC1; 1 Dec 2026)
- **Why:** the coordinator's brief. A project-level `table` kind whose columns the family defines; UC1's escalation matrix has Code, Trigger, Condition, Route to (queue), Urgency, Due within, Who decides and Conditional SOP. It needs search, add a row, 10 per page, Save as version and Confirm, "like the generic form".
- **Options (the content):**
  - (a) **`{rows: [...]}` under the section's fields as columns,** checked row by row with the generic field checks. The first column is the row key: filled and unique, ignoring case.
    - Pros: any family's table works with no code; the checks match the generic form's.
    - Cons: the row key is a convention, not a property.
  - (b) **A declared repeated field in the generic form.**
    - Pros: no new content shape.
    - Cons: no search, paging or row key.
- **Picked (a),** as agreed with Studio (A2 §1).
- **Options (where the PM edits a row):**
  - (a) **A row form below the table,** one row at a time, with each column's own control (label and help).
    - Pros: accessible; long cells (conditions) have room.
    - Cons: one more click per row.
  - (b) **Editing cells inside the table.**
    - Pros: fast for short cells.
    - Cons: eight controls per row in a narrow table; labels hidden.
- **Picked (a).**
- **Now:**
  - The table is checked when it is saved: at least one row, each row's cells against their columns, no other cell, and the first column filled and different.
  - **The console's table editor:**
    - search; "Add a row"; Edit and Remove per row; 10 rows a page;
    - empty states ("No rows yet", "No matches … Clear search");
    - Save as version and Confirm, as every setup section.
  - The section is done when its newest version is confirmed.
  - A table is a built-in screen, so its rows never travel as project settings in a task. They reach the agent through the library revision (A2 §3, built once A2 is agreed).
  - **Help text:** help/3.20.
- **Unchanged:** every other setup section, and KYC.

## D-173: the regulations library, and a bank rule's "implements regulation" (A2 §2, E-029 widget `regulations_library`; UC1; 1 Dec 2026)
- **Why:** the coordinator's brief.
  - A project-level `regulations` section: upload a regulation or add it by reference, with jurisdiction, version, effective-from and source.
  - Publish it so bank rules can cite it: a rule gains an optional "implements regulation" link.
  - Keep it separate from bank rules, and reuse the Policy page's document handling.
  - Studio's UC1 design adds: the citation and title as one value, the issuer, the status, and "effective" as a date or a note.
- **Options (where a regulation lives):**
  - (a) **The section's own content,** a versioned list confirmed like every setup section. Each regulation's text, when it is held, is a policy document of a new kind "regulation" (uploaded or pasted through the same document handling), referenced by id, version and fingerprint.
    - Pros: by reference is simply no document; one Confirm covers the list; the migration only widens the document-kind check.
    - Cons: a regulation's metadata is not on the document row.
  - (b) **Each regulation a policy document, like an SOP,** with its own approvals.
    - Pros: per-regulation approval.
    - Cons: new columns (id, issuer, version label, effective note, status, source); "by reference" means a document with no text; a new approval type.
  - (c) **Pasted text kept inside the list.**
    - Pros: no migration.
    - Cons: no file upload, and no reuse of the document handling.
- **Picked (a).**
- **Now:**
  - **The list.** Each regulation has an id of the PM's choosing, its citation and title, ISO jurisdiction, version, effective (a date or a note), issuer, status, source, and either its text or "by reference".
  - **The checks:**
    - at least one regulation, and ids that are different (ignoring case);
    - each holds its text or is by reference, not both;
    - a held text is this project's regulation document at that version and fingerprint.
  - **The text routes:**
    - `POST /setup/regulations` takes an upload, and `/setup/regulations/text` takes pasted text. Each makes a new document or the next version of the one given.
    - These documents are kept off the Policy page's list, like SOPs.
  - **The list route:** `GET /setup/regulations` gives the confirmed regulations.
  - **The rule link.** A bank rule's library details can name a confirmed regulation (`implementsRegulation`). The rule edit refuses any other.
  - **The console:**
    - the regulations editor: search, add, 10 a page, one edited at a time with Upload, Paste or By reference;
    - "Implements regulation" on the rule page.
  - **Help text:** help/3.21.
  - **The migration** `20261213000000_regulation_documents` (additive: the document-kind check gains `regulation`).
- **Interim, until A2 §3 is built:**
  - The section is done when confirmed with at least one regulation.
  - Once the library revision carries `regulations[]` (A2 §3, after A2 is agreed), it is done when the newest published revision holds one, as the brief says.
  - `implements_regulation` goes into the revision then too.
- **Unchanged:**
  - the bank's rules and documents on the Policy page;
  - SOPs;
  - KYC: a project without a regulations section refuses an "implements regulation".

## D-174: a field with role "output" is the agent's answer form, not the SME's (A2, approved by the owner; UC1; 1 Dec 2026)
- **Why:** UC1's task form, from Studio: its `outcome` section has 16 fields, each `role: "output"`, which are the agent's answer form (alert id, decision, rationale…). Under D-170's rule ("an output section keeps its tab while it has fields the SME writes"), UC1 would have shown a tab of 16 answer fields, and no task could have been complete. UC2–UC4's `deliverable` has no role and stays the SME's (checked read-only).
- **Options:**
  - (a) **The field's role marks it** (`role: "output"`, already in the field-role list). Agreed in A2, which the owner approved.
    - Pros: per field, generic, and data only.
    - Cons: a template must set the role.
  - (b) **Every field of a task-level `output` section is the agent's.**
    - Pros: no marker needed.
    - Cons: breaks UC2–UC4's `deliverable`.
- **Picked (a).**
- **Now:**
  - The SME gets no input for an answer field, and a task is not checked for one.
  - It never travels in the task body or "View as agent", whatever a draft holds for it. The RL Gym blocks a body that carries one (R7).
  - A section with nothing for the SME gets no tab.
  - The answer panel on Cases lists the answer fields with their labels, values and help, then the rest of the output contract; a field the contract requires is marked *.
- **Unchanged:** fields without the role; UC2–UC4; KYC.

## D-175: the library revision carries regulations, tables and each rule's regulation, as format v1.3 (A2 §3 and §4, approved by the owner; UC1; 1 Dec 2026)
- **Why:** A2, approved by the owner on 1 Dec ("Yes, approve with (b)", via the coordinator). The agent reads the project's regulations and tables with `regulation.read` and `table.read` (banking-tools v4 on banking-canonical@3), from the library revision a task pins. The brief: "Done when a published revision holds at least one regulation."
- **Agreed in A2, so not reopened:**
  - the body parts;
  - v1.3 only when used (R2 (a));
  - listing in the agent's text and reading through the tools (R5 (a)).
- **Options (a template section with nothing confirmed at publish):**
  - (a) **Refuse publishing,** naming the section.
    - Pros: a task can never pin a revision without its table or regulations; the RL Gym would block such a task anyway (R1).
    - Cons: the PM confirms them before the first publish.
  - (b) **Publish without it.**
    - Pros: no ordering.
    - Cons: every task pinning that revision is blocked at the RL Gym.
- **Picked (a),** as for every other missing library part ("never guessed").
- **Now:**
  - **The library revision** (`buildPolicyLibrary`) adds:
    - `regulations[]` from the newest confirmed regulations version (text and text SHA-256, or `by_reference`; `effective_from` for a date, otherwise `effective_note`; who confirmed and when);
    - `tables[]` from each table section's newest confirmed version (key, title, version, columns, rows, who confirmed and when);
    - `rules[].versions[].implements_regulation`.
  - **Refused with the reason:** a regulation of a rule that the confirmed regulations don't hold, a table or regulations section with nothing confirmed, or a regulation text that can't be read.
  - **The format** is v1.3 only when one of these is present. UC2–UC4 stay v1.2 and KYC v1.1, with the same bytes.
  - **The regulations section** is done when the newest published revision carries regulations; until then it says what to confirm or publish.
  - **"View as agent"** lists the revision's regulations and tables under the template's own section titles (the RL Gym renders the agent's text the same way). The text and rows are read through the tools, never copied.
  - **Help text:** help/3.22.
- **Deploy order (A2 §7):** the RL Gym's part (`74129b2`) goes first. No v1.3 revision is published on any stack before the RL Gym confirms its deploy, each deploy on the owner's go.
- **Unchanged:** every revision already published; KYC; UC2–UC4.

## D-176: the Starting point shows each case's work item from Studio's dataset version (A2 §6, approved by the owner; UC1; 1 Dec 2026)
- **Why:** E-027 §2, with Facts folded into the Task tab as a read-only "Starting point": case and alert id, bank, scenario and version, review window, assigned and due. Studio's design takes these from the case fixture, but Authoring held only `{case_id, entity, sha256, variant}` per case. A2 §6, approved by the owner: Studio's `dataset_version.cases[]` gains an optional `work_item: [{label, value}]`, which Studio derives at publish from a label-to-field list kept with the dataset.
- **Options (a malformed work item):**
  - (a) **Ignore it whole.**
    - Pros: never half-read; the Starting point falls back to the case id and the bank.
    - Cons: Studio isn't told.
  - (b) **Refuse the dataset push.**
    - Pros: Studio learns at once.
    - Cons: a display field would block the data every task depends on.
- **Picked (a),** as Authoring told Studio.
- **Now:**
  - Each dataset version's view carries `workItems` per case, taken whole when well formed: at most 20 pairs, a label of 1–80 characters, a value of at most 500.
  - The Starting point (D-170) shows them verbatim for the task's first case.
  - The intake already lets the extra case field through; it is stored with the envelope as sent.
- **Unchanged:** datasets without work items (the Starting point shows the case id and the bank); the RL Gym, which never reads it (R3).

## D-177: "View as agent" words regulations, tables and cited rules as the agent's text does (the RL Gym's lines; UC1; 1 Dec 2026)
- **Why:** the RL Gym found that "View as agent" (D-175) worded regulations and tables differently from the text the RL Gym gives the agent (`74129b2`), and that it showed cited rules as JSON. The SME's preview has to read as the agent's text does, which is also what the instructions hash covers. One side had to change.
- **Options:**
  - (a) **The preview uses the RL Gym's lines.**
    - Pros: the preview matches the agent's text and its hash; the RL Gym's build, ready to deploy, stays as it is.
    - Cons: Authoring follows the RL Gym's wording.
  - (b) **Keep Authoring's wording; the RL Gym switches.**
    - Pros: no change here.
    - Cons: a build that is ready to deploy changes and is tested again.
- **Picked (a),** as the RL Gym recommended.
- **Now, under each section's own title:**
  - **Every value** is trimmed of surrounding spaces and a number prints as its digits. An empty part is left out whole, with its comma or brackets. This is how the RL Gym's renderer does it (checked with the RL Gym on 1 Dec).
  - **Regulations:** `Regulations in force:`, then `- {title} (regulation {id}, {jurisdiction}, version {version})` for each regulation. Jurisdiction and version are left out when empty. The title has no fallback; the regulations library requires one.
  - **A table:** `Table {title} (table {key}, version {version})`. The key stands in for an empty title; version is left out when empty. Rows are never listed.
  - **Cited rules:** the field's label and `:`, then `- Rule {ruleId} v{ruleVersion} ({locator}): "{quote}"` for each citation.
    - An empty version, locator or quote drops ` v…`, ` (…)` or `: "…"`, for example `- Rule R-1 v3: "Escalate."`.
    - Then `. Applies to: …`, `. Why: …` and `. Exception: …`, each only when that note reaches the agent and is written. A note of only spaces isn't written.
    - Never the text hash, and never as JSON.
  - **Where:** the SME's "View as agent" and the PM's and reviewer's "What the agent sees" show these lines as they are.
  - **The view's context** carries each regulation's jurisdiction from the library revision.
  - **The near-duplicate text** keeps a section's lines. A section without them reads exactly as before.
- **Unchanged:**
  - what the RL Gym receives (the task body and the library revision);
  - UC2–UC4 and KYC: no v2 form other than UC1 has a citation field (checked read-only on the serving database).

## D-178: a skill may be up to 300 characters on the template page, in template edits and on job descriptions (Studio's UC1 US draft; the owner's "Yes, fix and deploy"; 1 Dec 2026)
- **Why:**
  - **What happened:** Studio's UC1 US release (rev 7) reached Authoring as draft `f4c65165-1d97-48c6-abe6-3e6fa41367e9`. Its first authoring skill is 105 characters.
  - **Why it failed:** the template page's blueprint allowed 100 characters per skill. Its request failed (500), and the page showed "not found", so the Admin had no Publish button.
  - **Why Studio couldn't fix it by sending again:** a workflow takes no new version while a draft exists. A draft can only be published (only published versions can be retired), and publishing needs the same page.
- **The cause:** a Studio (joint) proposal's skills part is the RL Gym's schema. Authoring stores it as received and checks only that mandatory skills are listed; it sets no length. What Authoring read back was held to a tighter limit than what it accepted.
- **Options:**
  - (a) **Raise the limit where a template's skills are read back** (the template page's catalog, template edits, job descriptions) to 300 characters, the length the rubric already allows for a skill.
    - Pros: the draft opens and publishes as Studio sent it. Nothing Studio sends is changed here.
    - Cons: a skill over 300 characters would still stop the page.
  - (b) **Refuse long skills at intake.**
    - Pros: Studio learns at once.
    - Cons: changes the contract with Studio, and doesn't open the draft already here.
- **Picked (a),** on the owner's "Yes, fix and deploy".
- **Now:** one constant, `SKILL_MAX_CHARS` (300), sets the limit in all three places: the template page's catalog, template edits, and job descriptions written or edited by a PM. Generated job descriptions never checked a skill's length.
- **Unchanged:**
  - the intake formats Authoring owns: golden packs and the v1 template spec keep 100;
  - what the RL Gym and Studio receive.
- **Open:**
  - **Studio's skills:** Studio split them at commas, which cut sentences in two (for example, "the bank's escalation matrix and SAR referral routes."). These skills feed the job descriptions, so Studio should fix the split in a later revision.
  - **Intake limit:** a length limit at intake for joint proposals would change the contract, so it isn't made here.

## D-179: the template page says what failed instead of "not found" (the owner's "Yes, fix it here"; 1 Dec 2026)
- **Why:** on 1 Dec, the UC1 US draft's page showed "not found" because its details request failed (D-178). The page treated every failure as "not found". That hid the Publish button and sent everyone looking for a template that was there.
- **Options:**
  - (a) **Say what failed, and keep the rest of the page.**
    - Pros: the owner sees the real problem, and actions that don't need the details still work.
    - Cons: none found.
  - (b) **Keep "not found" for every failure.**
    - Cons: misleading, as on 1 Dec.
- **Picked (a).**
- **Now:**
  - **"Not found"** shows only when the template request answers 404: the template isn't there, or this user may not see it.
  - **Any other failure of the template request:** the page says "Could not load this template ({status}). Try again in a moment."
  - **Version details that fail to load:** everything else still shows: title, status, actions (Publish on a draft), versions, tutorial and benchmark.
    - In place of the details, the page says "Could not load this version’s details ({status}). Try again in a moment."
    - For Admins it adds "The actions above still work."
    - Create project stays, as the details have it.
- **Unchanged:** the API, and the page when everything loads.

## D-180: a rule key given as the id is kept exactly; keys made from a title keep whole words (the owner's "Yes, change Authoring"; design D-201; 2 Dec 2026)
- **Why:**
  - **Typed keys:** the UC1 US template and the RL Gym cite `PIL-TRG-US-01`, `PIL-EVD-01` and `PIL-CLS-01`. Authoring added `R-` to every key, so a PM who typed `PIL-TRG-US-01` got `R-PIL-TRG-US-01`, and the ids no longer matched. No click gave the exact id.
  - **Keys made from a title** were cut at 40 characters, often mid-word (`R-PIL-TRG-US-01-COUNT-TO-BASELINE-THRESHOL`).
- **Options:**
  - (a) **Keep a given key exactly as given.**
    - Pros: the id the PM or the design chose is the id the agent gets.
    - Cons: a code change; a key typed twice can no longer become `-2`.
  - (b) **Keep the prefix; the template and the RL Gym cite `R-` ids.**
    - Cons: every design and template must learn Authoring's convention.
- **Picked (a),** on the owner's "Yes, change Authoring" (2 Dec).
- **Now:**
  - **A typed key** ("Add a rule by hand") is the rule's id exactly as typed, without spaces around it. No `R-`, no suffix.
    - It must be a valid id: letters, digits, dots, underscores and hyphens, up to 80 characters, starting with a letter or a digit (the project-policy id pattern). Otherwise the request is refused (422, `INVALID_RULE_KEY`). The form's limit moves from 60 to 80 to match.
    - A typed key already used in the project is refused (409): "A rule with the id … is already in this project. Open that rule to change it, or give this one another id." Before, it quietly became `R-…-2`.
  - **The same rule** holds for the design import's row ids (D-181) and numbered paragraphs (D-185).
  - **A key made from a title** still starts with `R-`. It is no longer cut at 40 characters: it keeps whole words, up to 72 characters after `R-`, so with a `-2` suffix it stays a valid 80-character id. A second rule with the same title still gets `-2`.
- **Unchanged:**
  - Existing rules and their keys: nothing is rewritten. The UC1 project's 8 extracted rules keep their keys.
  - Keys proposed by an extractor (no live adapter proposes one), the seed job, the library copy and the KYC v8 successor job: `R-` is added as before. The copy jobs copy keys that already have it.
- **Supersedes:** D-162's note that "Authoring's rule ids carry an `R-` prefix", for typed keys.

## D-181: "Import from design" on the Setup tab: a review per part, only the ticked parts, each import kept with its design run (E-030 B; the owner's "both, start with B"; 2 Dec 2026)
- **Why:** the template design's setup values already hold a bank's profile, regulations, rules, SOPs, escalation matrix, and environment and data. The PM retyped them tab by tab.
- **Now:**
  - **Where:** the project Setup tab, card "Import from design". The project's PM or an Admin; a Reviewer gets 403, another PM 404.
  - **The file:** the setup values file (`uc1-us-setup-values.json`: `design_run` and `values`) or the design bundle (`bundle.json`: `setup_values.<BANK>`), JSON up to 2 MB. A bundle with several banks asks which bank first.
  - **The review** (a dry run; nothing is saved) shows, per part (Bank profile, Regulations, Bank rules, SOPs, each table such as the escalation matrix, Environment and data):
    - what importing it adds;
    - what the project already holds and keeps (D-182);
    - notes on what the design leaves out (D-183);
    - problems that stop it.
  - **Ticked at first:** the parts that add something, have no problems and don't replace a confirmed version.
    - A part with problems or nothing to add can't be ticked, and says why.
    - The button says "Import N parts". With none ticked it is disabled and says "Tick at least one part to import."
  - **Import:** only the ticked parts, in one transaction.
    - A ticked part with a problem stops the whole import (422 `DESIGN_PART_BLOCKED`), and nothing is saved.
    - Ticked parts with nothing to add: 422 `NOTHING_TO_IMPORT`.
  - **What lands:**
    - **Bank profile:** a new version, not confirmed.
    - **Regulations:** a new version of the section, the design's regulations by reference, not confirmed.
    - **Bank rules:** one rule per row, keyed by the row's id exactly as given (D-180), as unticked drafts with origin `design:<run>`.
      - Each quotes the generated policy document "Design import: ENTITY rules": a bank policy in the profile's jurisdiction, one numbered paragraph per rule. A later import adds a version to the same document.
    - **SOPs:** listed on the SOPs tab as "Text needed" (id and title, with "Add its text"). No document is made without its text.
    - **Tables:** a new version with the rows under the template's columns. The design's "—" is an empty cell.
    - **Environment and data:** D-184.
  - **Never** confirmed, approved, ticked or published by the import. The PM still does each, on its tab or the Policy page.
  - **Kept:** each import is a `ProjectDesignImport` row: design run, bank, the file's fingerprint, the parts and what each saved.
    - Append-only, enforced in the database. Audited as `project_setup.design_imported`; each rule as `policy.rule_created` "from design run …".
    - The screens say "From design run X" on a profile or section version an import created, on SOPs whose text is needed, and as a rule version's origin. The card lists earlier imports.
- **Unchanged:** saving and confirming on each tab (the profile and section saves now share their code with the import); every existing project's content. No import was run on any project.

## D-182: what the project already holds wins; the design only adds what is missing (E-030 B; 2 Dec 2026)
- **Bank profile:** the design fills the newest profile of the same entity.
  - It adds only what is missing: working hours, holidays (by date), queues (by id), internal due times (by item), authority (by role) and hierarchy sources. Saved values stay.
  - If that profile's newest version is confirmed, tasks keep using it until the PM confirms the new one. The part is not ticked at first, and says so.
  - The design's profile key is used only for a new profile. If another entity already uses it, the part can't be imported.
- **Regulations:** a design regulation is already held when:
  - its given id is in the library, or
  - a held regulation's title or source starts with its citation (the title's part before " · "). For example, "31 CFR 1020.320, Reports by banks…" holds "31 CFR 1020.320 · U.S. bank SAR rule".
  - A made-up id that is already used gets `-2`.
- **Bank rules:** a row whose id is already a rule in the project is left as it is. No new version is made.
- **SOPs:** an id already in the library is left. An archived id is noted, not listed.
- **Tables:** rows are matched by their key (the first column, ignoring case). Rows already held stay as they are.
- The review lists each of these under "Already in the project, kept as it is".

## D-183: what the design doesn't give is left for the PM, in plain words, never guessed (E-030 B; 2 Dec 2026)
- **Regulations come without their text:** they are added by reference. The PM uploads or pastes the text later, or keeps them by reference.
- **Regulation ids the design doesn't give** are made from the jurisdiction and issuer (`US-FINCEN`), with a note that the PM may change them before confirming.
- **A rule without a kind** (must, must not, may, definition) gets kind "unknown", so it needs definition until the PM chooses it on the rule's page. A "kind" column is read when the design has one.
- **Left out with a note:**
  - holidays given only as a count ("11 in 2026");
  - a due time without a duration;
  - working hours that aren't a start and end time;
  - a queue whose acknowledgement target isn't a duration.
- **SOP text:** the design gives none, so each SOP is listed as "Text needed" until its text is uploaded. With A2 (D-186), one file may hold several SOPs.

## D-184: environment and data are bound only to the template's environment and to versions Studio has released (E-030 B; 2 Dec 2026)
- **Bound only when** all of these hold:
  - the design's environment id is the template's environment (its family);
  - the environment version is a version number (`3`, `v3`, `version 3`). Words such as "(released after Environment Studio)" are not one;
  - Studio has sent the dataset, and the version given. With no version number, the newest version Studio has sent is used, with a note.
- **Otherwise:** the part says "Environment and data stays as it is: it is bound only to versions Studio has released", with each reason.
- **Ticked at first** only when the section has no binding yet. An existing binding gets a new version only when the PM ticks the part.
- **UC1 US today:** the design's file binds nothing. Its environment version isn't released, and it names `uc1-us-env`, while the live UC1 US template's environment is `uc1-us-a2`.

## D-185: a numbered paragraph is one rule, keyed by its number (A1; design D-201; 2 Dec 2026)
- **Why:** in the UC1 US project the extractor read the bank's three numbered paragraphs (`PIL-TRG-US-01`, `PIL-EVD-01`, `PIL-CLS-01`) as eight rules.
  - Each was keyed from its own title, cut at 40 characters (`R-PIL-TRG-US-01-COUNT-TO-BASELINE-THRESHOL`).
  - The template and the RL Gym cite the paragraph numbers.
- **Now:** after the extractor answers and before any rule is saved, a fixed step runs (no AI decides it).
  - **It finds the document's numbered paragraphs.** A numbered paragraph starts with a line that begins with an id and a full stop ("PIL-TRG-US-01. "). The id is capitals and digits with at least one hyphen, up to 72 characters (a rule id is up to 80, with room for `-2`); Markdown marks around it are allowed. The paragraph runs to the next blank line or the next numbered line.
  - **It places each candidate** by its requirement's quote, or else its requirement, or else another of its quotes.
  - **It saves the candidates of one numbered paragraph as one rule,** keyed by the number exactly (D-180):
    - **Requirement:** the paragraph's own words. Its quote is the whole paragraph with its number, with single spaces; or exactly as in the document when only that is found (a paragraph over several lines holding an id such as `America/New_York`).
    - **Title:** the extractor's titles of its parts, joined.
    - **Kind:** the parts' kind when they agree. When they don't, it is unknown, so the rule needs definition and the PM chooses.
    - **Lists:** scope, prerequisites, evidence, exceptions, precedence and open questions hold all the parts' items, without repeats. Each part's quotes follow its items.
    - **A note** in the rule's open questions says how many rules the extractor read in the paragraph, and where the parts disagreed (kind, effective dates, visibility).
  - **Candidates outside a numbered paragraph** are saved as before.
  - **The number already used:** if the number is already a rule's id in the project (the same document extracted again), the next free id is used (`PIL-TRG-US-01-2`). Nothing existing is rewritten.
  - **Left as the extractor read it:** a paragraph longer than a rule can hold (4,000 characters).
  - **Nothing invented:** a numbered paragraph the extractor found no rule in gets none. The step joins candidates; it doesn't add rules.
  - **PDF:** a paragraph split across a page break may not resolve as one quote; the rule then needs definition until the PM fixes the quote.
  - **Audit:** `policy.extraction_completed` also says how many candidates the extractor read and how many numbered paragraphs became one rule each.
- **Checked on UC1 US's own extraction** (read only, nothing saved): its 8 candidates become 3 rules.
  - `PIL-TRG-US-01` from 4 parts, `PIL-EVD-01` from 2, `PIL-CLS-01` from 2. Every requirement quote resolves.
  - `PIL-TRG-US-01` and `PIL-CLS-01` need definition: their parts were read as different kinds of rule.
- **Where it runs:** the policy worker. It takes effect when the worker restarts, which is the owner's decision.
- **Unchanged:**
  - the UC1 project's 8 extracted rules (rule set v1; the PM unticks them);
  - the extractor and its prompt;
  - rules added by hand and by the design import, which already use the given id.

## D-186: one file holding several SOPs adds one SOP per section headed by its id (A2; 2 Dec 2026)
- **Why:** a bank often keeps its procedures in one document. In the UC1 US design these are `SOP-L1-TRIAGE`, `ESC-02`, `ESC-03` and `ESC-04`. Until now each SOP had to be uploaded on its own, with its id and title typed by hand.
- **Now:** the SOP card has a third way to upload, "One file with several SOPs" (PDF, Word, text or Markdown).
  - **The headings:** a fixed step (no AI) finds each line that begins with an SOP id followed by its title.
    - The id is capitals and digits with at least one hyphen, up to 40 characters.
    - The title comes after a dash, a colon or a full stop ("SOP-L1-TRIAGE — Level 1 alert triage", "ESC-02: Level 2 escalation", "ESC-03. Urgent routing"), or the line holds the id alone.
    - Markdown heading and bold marks are allowed ("## ESC-02 Level 2 escalation", "**ESC-03.** …").
  - **Not headings:**
    - On a plain line, a title longer than a heading (over 120 characters or 14 words), such as a bank's numbered rule sentence;
    - an id in the middle of a line;
    - a sub-number ("ESC-02.1");
    - anything in a code block.
  - **The review, before anything is saved:** each SOP found, ticked, with its id and title filled in and editable.
    - The title comes from the heading. For an id alone, it comes from the SOP of that id in the library, or from the design import's list.
    - Each SOP shows its line, size and first words, and whether it is a new SOP, the next version of one in the library, or listed by a design run.
  - **Unticking** a line that doesn't start an SOP keeps its text in the SOP above it. Text before the first ticked SOP isn't added; the review says how much.
  - **Add N SOPs:** the API reads the same file again (the review's file hash must match), splits it the same way, and adds each ticked SOP in one transaction.
    - Each SOP runs from its heading line to the next ticked one, stored as `<id>.md` (Markdown files) or `<id>.txt`.
    - An id already in the library gets its next version; the same text again reuses that version.
    - Each is a draft: approving it stays the PM's. The design's "Text needed" row goes once its SOP has text.
  - **When Add is disabled, it says what is missing:**
    - none ticked;
    - an id missing or not an SOP id;
    - a title missing;
    - two SOPs with one id;
    - an SOP with no text under its heading;
    - a file with no SOP heading (with an example of one);
    - more than 50 SOPs in one file.
    - The single upload's button now says what is missing too: the id and title, a valid id, the file, or the pasted text.
- **Audit:** each SOP is audited as before (`policy.sop_created`, `policy.document_version_added`), plus one `policy.sops_added_from_file` with the file's name, hash and the SOPs added.
- **API:** `POST /projects/:id/setup/sops/file` (multipart). `?dryRun=1` lists the headings and saves nothing. Otherwise the request carries the fields `sha256` and `sections` (the ticked headings with their ids and titles), then the file.
- **Unchanged:** the single upload, approving an SOP, and the library revision.

## D-187: a design rule may give what the policy library export needs; importing again fills only a draft's empty fields (design D-215; 2 Dec 2026)
- **Why:** E-030 imported each rule with only its text, scope and source. The policy library export (C1) also needs each rule's kind, issuer, jurisdiction, subject and scope, and each approved version's condition and in-force date. The owner had to add all of these by hand on each rule's page.
- **Now:** a rule given as an object may also carry these fields, named as in C1:
  - `requirement_type`: obligation, prohibition, permission or definition (or must, must not, may);
  - `kind`: business rule, policy or regulation. A requirement type's words in `kind` are still read as the requirement type, as in D-181's files;
  - `issuer`: federal, state or bank;
  - `jurisdiction`: an ISO 3166 code (US, or US-NY for a state);
  - `subject`: case or party;
  - `scope`: a process name, or C1's scope object (process, customer types, product lines, channels);
  - `implements_regulation`: a regulation id;
  - `condition`: null, or the words "always within its process", for a rule that applies across its process; or a clause-condition.v1 predicate. A rule without the key has no condition set;
  - `in_force_from`: a date (YYYY-MM-DD).
  - A value that isn't valid is left out, with the reason in plain words, and the rest of the rule is still read. Rows given as arrays are read as before.
  - Example: `{ "id": "PIL-TRG-US-01", "text": "…", "applies": "…", "source": "…", "status": "Draft", "requirement_type": "obligation", "kind": "business_rule", "issuer": "bank", "jurisdiction": "US", "subject": "case", "scope": { "process": "transaction_monitoring" }, "condition": null, "in_force_from": "2026-01-01" }`.
- **New rules** take what the design gives. A rule the design gives no jurisdiction takes the bank profile's when that is an ISO code, as its document does; the review says so.
- **Rules already in the project:**
  - A rule that is still a draft (draft or needs definition) is filled only in the fields it leaves empty. What the PM set is never overwritten; a null condition counts as set.
  - The fill is the same edit a PM makes on the rule's page (a draft is edited in place). It is audited as `policy.rule_filled_from_design`, with the fields filled.
  - An approved or excluded rule is never changed. The review says which of the design's fields it leaves out.
  - Nothing is ticked, approved or published.
- **What a save checks is checked here too:**
  - a condition, against the project's fact catalog;
  - the regulation a rule implements, against the project's confirmed regulations.
  - A value that doesn't pass is left out with its reason, and the rest of the rule imports. Importing again fills it once the project has the fact or the confirmed regulation.
- **The review** says what each new rule comes with, and, per rule, what the export still needs from the PM ("The design doesn't give PIL-EVD-01's kind, issuer, …: add them on the rule's page before you tick it").
- **Unchanged:** rule ids (D-180), the generated rules document, and every approved version.

## D-188: a quote with words joined by an underscore is found however its lines are broken (2 Dec 2026)
- **Why:** the quote matcher read every `_`, `*` and `` ` `` in a quote as Markdown emphasis and dropped it, then asked for a space between the words on either side. A quote holding an id such as `America/New_York` was found only when its spacing matched the document exactly. Joined onto one line (as A1, D-185, quotes a numbered paragraph over several lines), it was a mismatch, and A1 fell back to the paragraph's own line breaks.
- **Now:** marks that join two words with no space between them are part of the wording.
  - The document must hold the same marks there, or the same marks escaped (`New\_York` in Markdown).
  - Emphasis around separate words is still free, as before.
  - Still strict: `New_York` doesn't match `New York`, `NewYork` or `New*York`, and `snake case` doesn't match `snake_case`.
- **Effect:** A1 now quotes such a paragraph with single spaces, like any other. The resolver is shared by extraction (the policy worker) and by rule edits (the API): both take it when they restart.
- **Unchanged:** quotes already saved, and their resolutions.

## D-190: "Author with AI from my document" on the AML (v2) SME task screen (E-027 §7.1; owner, 2 Dec 2026)
- **Why:** the owner's ask of 2 Dec, 13:30 CST, for the bank SME's run on 3 Dec. The design is E-027 §7.1 (design repo); the checks are the /author-task flow's (`check_task.py`).
- **Where:** a card above the tabs of an editable v2 task (`sectionsForm`). KYC's "Start from a document" is unchanged, and so is its 10 MB upload.
- **The flow:**
  1. **Upload:** Word (.docx) or PDF, up to 5 files of 20 MB each, with the "no customer data" declaration. Each file goes through the KYC upload's own text reading, malware scan and real-identifier scan; a file that looks real is refused before any model call. The SME app's proxy lets 20 MB through on this one route only.
  2. **The case:** "Which case is this task about?" lists the newest dataset version's cases for the project's bank, starting on the task's own case. "Let the AI find it in my document" is the other choice. A task doesn't store its case slot yet, so the SME picks it (deviation, below).
  3. **Fit check first** (one model call). The document doesn't fit when:
     - it shares nothing with the template's workflow;
     - no part of it matches the task's case, or it holds several parts and no case was picked (nothing is guessed);
     - its part is about another case than the one picked;
     - the project lacks something the document needs. Each gap is listed with the change it needs: (1) new records of existing kinds, (2) a new SOP, queue or decision value, (3) a new record kind or tool. Nothing is filled; the SME is told the Admin follows up, and the gaps go on the task's history.
  4. **The proposal:** every tab except the agent's answer. Each value has its source chips: the document's page or line with a quote, a rule id, an SOP id, a case id, a record id (a work-item value of the case), or the computed key. Values are kept to each field's type and allowed values; cases come only from the dataset for the bank, the task's case first. The screen says which files were read and which part was used.
  5. **The checks** (`check_task.py`'s, on the draft the proposal would make): required fields; no give-away words in fields the agent sees (the objective is exempt); the case is in the dataset and its bank matches; allowed decisions only; every rubric criterion filled; critical controls listed. A case with no decisive evidence ids, or no critical controls, gets a warning.
  6. **Judging:** Correct, Change (edited inline, in the item's own control) or Exclude for every item. When a changed value differs from the item's computed key, the screen keeps both and asks for one line of reason; the SME's value wins, and the difference goes to the Admin (`task.document_draft.key_disagreement`).
  7. **Apply** puts the kept items into the draft and saves it. The SME then uses Save, Run checks and Submit as usual. The AI never saves without Apply, never submits and never decides.
- **The task's history, for the Admin** ("How this task was made" on the review page): per run, the files, when they were uploaded, when the proposal was asked for, ready and first shown, when judging finished, Correct / Change / Exclude per tab, each key difference with the SME's reason, and the gaps. The same times and counts are in the audit log (`task.document_draft.requested`, `.proposed` or `.not_a_fit`, `.shown`, `.judged`, `.reapplied`).
- **Model:** `AUTHORING_MODEL` on Vertex (ADC), as AI Extract. Tests use the mock. A busy model says to try again in about a minute; every error is shown as the server words it. The screen never says "skill".
- **Help:** four help texts (help/3.23): Author with AI from my document, Fit check, Source chip, Correct, Change or Exclude.
- **Data:** a new table, `TaskDocumentDraft` (migration `20261215000000_task_document_drafts`, additive). Documents are stored as the KYC upload stores them (`TaskSource`); the dataset never holds them.
- **Deviations from E-027 §7.1, for the owner:**
  - The SME picks the task's case, because tasks don't store their case slot yet. It starts on the task's own case.
  - Whether decisive evidence ids exist can't be checked: Authoring holds no records. A case without any gets a warning.
  - `check_task.py`'s "route and status agree" check is UC2-specific and isn't run.
  - No computed keys exist in Authoring yet. The disagreement rule is built and tested and works as soon as a case carries a key (D-191).

## D-191: The template checks C1 itself: the trigger result and the three trigger checks (C1 trigger checks contract, D-220; owner, 2 Dec 2026)
- **Why:** the owner's ask of 2 Dec, 13:30 CST, for the bank SME's run on 3 Dec. C1 ("Scenario verification") is graded by comparing the agent's trigger result and each trigger check's met value with the case's key. The contract is the coordinator's `c1-trigger-checks-contract.md` §1–3, §6 and §8 (design repo D-220). KYC is unaffected: v1 forms have no declared scale, and a v2 form without criterion checks behaves as before.
- **Intake** (Studio's proposal, or an Admin's upload): `declaredScale.criterionChecks`, a list of `{id, check {kind, params, summary}}`. It is stored exactly as sent and stays strict: a misspelt or snake_case key is refused. A template is refused when a check:
  - names the same criterion twice;
  - names a critical failure (a criterion check names a rubric criterion);
  - uses a grader kind the template doesn't list;
  - reads `outputs.<field>` that the output contract lacks.
- **The key:** a `field_match` check's `fields[].from_key` of the form `outputs.<field>` names the output values each case's key gives, as `expected.outputs`:
  - `compare: "exact"`: one of the contract's values (C1: `trigger_verification` = met, not met or unable to verify);
  - `compare: "by_id"`: one item per id the contract lists, each with its `match` fields (C1: `trigger_checks`, `met` per credit_count, distinct_senders and ratio_to_average);
  - `null` ("can't tell") only where the contract's type allows it, and it is never `false` (strict null).
  - Every case needs them, so the Cases tab isn't complete, and the task can't be submitted, without them.
- **The SME's screen:**
  - **Cases tab:** "What the agent must report, as C1 checks it", with the check's own summary. The trigger result is a pick list; each trigger check is Yes / No / Can't tell. Nothing is pre-filled, and none of it reaches "View as agent". Labels are the contract's `title`, else the field name in words.
  - **Rubric tab:** C1 says "How it is checked: …" instead of a grader to pick. A rubric without a C1 is refused ("the template checks C1 itself…").
- **The PM's screens:** the review page shows each case's trigger values in words, and shows that C1 is graded by the template's check, whatever the author picked before. The rubric defaults list "C1 is checked by the template: …".
- **The export** (contracts-e022 §8 addition):
  - **task_cases:** `expected.outputs` holds only the compared fields, by output-contract name. A by_id item is reduced to its id and compared fields, in the contract's order of ids; `observed` is not graded and not sent.
  - **The rubric:** C1 is `grader {kind: "field_match", criterion: "field_match-c1"}` (`<kind>-<id in lower case>`, as A1). The check is never copied onto the rubric; `declared_scale` carries no `criterion_checks`.
  - **The agent's task** never holds the key.
- **AI from my document (D-190):**
  - The proposal may give a case's trigger values. They are kept to the contract's values and ids, and each value left out is named.
  - The judging list shows them in words, or says that the SME picks them on the tab.
  - Apply keeps the values the SME already chose for a case when the kept proposal gives none for it.
- **Move to the new version:** an approved task without the values goes back to its author, with one reason per missing value. Its draft is carried as it was; no value is filled in for the SME. The earlier approved record and its envelopes are unchanged.
- **No migration.**
- **Open, for the owner:**
  - **"Proposed from the computed key" is not built.** Authoring holds no keys: `fixtures/keys.json` is Authoring-only and hasn't been handed over. Until it is, the SME picks the values, or the AI proposes them from the SME's document.
  - **After the move, TD-01 goes back to its SME,** because its approved version has no trigger values. The SME gives them and submits, and a PM approves again before the re-export. The earlier approval is never extended to a new form.
  - **Wording:** the field reads "Trigger verification" because the contract gives no title. Studio can set `title: "Trigger result"` to match the owner's wording.

## D-192: With no case picked, the card takes the case from the SME's document; each run's record gains Apply and the fit check (owner, 2 Dec 2026)
- **Why:** the owner tests "Author with AI from my document" on an unstarted task with a generic slot (no case), and wants to measure how well authoring from a document works. Relayed by the coordinator on 2 Dec: "/author-task should be integrated with Authoring. SME will author the task only through document." The card must find the case id the document names, confirm it is in the project's dataset for the task's bank, and otherwise say so and fill nothing.
- **The case, with no case picked** (the picker's "Let the AI find it in my document"):
  - The fit check gives the case the document names: its case id, or a record of it that a case's summary shows (an alert id, for example).
  - Authoring then checks it against the newest dataset version's cases for the task's bank. Letter case doesn't matter; the id is kept as the dataset writes it.
  - When the document names no case, or a case that dataset lacks (another bank's included), the run is not a fit. The reason names the case and the bank, and nothing is filled.
    - A case that dataset lacks is named even when the fit check itself found no fit.
    - When the fit check found no fit and names no case, its own reasons stand (several parts, another bank, a document about something else).
  - Before this, a one-part document with no case was used whole and the first dataset case was proposed. That guess is gone.
  - With a case picked, nothing changes: the part used must be about the picked case (D-190).
  - The fit prompt is now `v2-document-draft/3`.
- **The record of each run** (the Admin's "How this task was made"; never the document's text):
  - **Times:** upload, asked, proposal ready, first shown, judging finished, and now **applied**: when the kept items are in the SME's saved draft.
    - Apply is recorded once, after judging, and audited (`task.document_draft.applied`).
    - "Judging finished" is when the SME's marks reach the server, on pressing Apply.
    - When the save fails, Apply isn't recorded, and the Admin reads "Judged; Apply not recorded".
  - **Marks:** Correct / Change / Exclude per tab (D-190).
  - **The fit check's result:** whether the document fitted, its summary and reasons, and the part used.
  - **The case,** and where it came from: picked by the author, or found in the document.
- **Migration:** one additive column, `TaskDocumentDraft.applied_at` (`20261215000100_task_document_draft_applied_at`).
- **Relayed by the coordinator on 2 Dec, recorded here:**
  - **Keys stay out of Authoring today.** The AI proposes a case's trigger values only from the SME's document, with a quote, when the document states them; otherwise the SME picks them, unproposed. The owner decides on the key file at 16:00 CST.
    - This is now enforced. Values that come without the document's own words are left out, and the run's notes say so.
    - The quote becomes one of the case's sources on the judging list.
  - **TD-01's send-back on the move (D-191) is acceptable for today, for TD-01 only.** The owner redoes its four trigger values.
  - **Follow-up, needed before real SME tasks are accepted: "Admin completes new fields without re-review".** The owner's rule is that a new version of the same use case keeps the SME's approval. An accepted task would stay accepted, and an Admin would fill the fields the new version adds in one audited step. Not built.

## D-193: Trigger checks are defined by each scenario; decisions come only from the template (C1 trigger checks contract §9; owner, 2 Dec 2026 ~16:40 CST)
- **Why:** the six SME tasks span four alert scenarios, each with its own trigger checks. Contract §9 (coordinator, relayed 2 Dec):
  - `trigger_checks.id` is a plain string, with no enum.
  - A case's allowed ids are its alert scenario's `parameters.checks`:

    | Scenario | Checks |
    |---|---|
    | US-SCN-06-P2P | credit_count, distinct_senders, ratio_to_average |
    | US-SCN-RM | incoming_total, outflow_share, distinct_beneficiaries |
    | US-SCN-STR-RTL and US-SCN-STR-SB | deposit_count, each_under_10000, total_over_10000 |

  - Grading is unchanged: by_id on `met`, with strict null.
  - The key carries the case's own scenario's ids.
  - Authoring's Cases tab lists the case's scenario checks, not three fixed ones.
- **Where Authoring reads them: the "case scenario checks" interface.**
  - **Before this,** Authoring received only `case_id`, `sha256`, `entity` and `work_item` per case, and `collections` held summaries without rows.
  - **The shape:** each `cases[]` entry of Studio's dataset version may carry `scenario: {id, version, checks}`. Authoring proposed it on 2 Dec. The coordinator agreed it, and Studio takes it (studio-case-scenario-checks.md, an addendum to contracts-e022 like A2 §6). Studio ships it with its A and B commits.
  - **Studio's strict form, read exactly:**
    - `scenario` is optional, and closed.
    - `id` (the alert's `scenario_code`) and `version` (the catalog's version, e.g. `"1"`) are required strings of 1–80 characters.
    - `checks` is optional, and absent when the scenario record has none. When present, it is 1–20 unique non-empty strings of at most 80 characters, copied verbatim and in order from the record's `parameters.checks`.
    - A case with no alert has no `scenario`.
  - **How Authoring reads it:** a `scenario` in this form is taken whole. Anything else (a version that isn't a string, a check twice, an empty list) is ignored whole, never read half. Studio's own gate blocks a publication whose checks break the form.
  - **Intake:** the intake route passes case entries through and stores the envelope as sent. So Authoring already accepts `cases[].scenario`, live build included. This change is what reads it.
  - **Never parsed from display text:** the work item's "Scenario" line stays display text only.
- **One case's checks** (`caseKeyOutputFields`), wherever a case's key is read:
  - **Present:** a by_id list's ids are the scenario's checks, in the scenario's order.
  - **Missing for a case whose fixture is chosen** (no scenario, or a scenario without checks):
    - the task's checks raise one problem for the template's owner, not the author: "the project's dataset doesn't give the checks of this case's scenario; ask the PM";
    - the Cases tab says so and lists nothing.
    - **Only templates that need per-case checks** (coordinator, 2 Dec): the problem arises only when the template's criterion check compares a by_id list without listed ids, as UC1's C1 does. A template without one is never asked for checks, so a case without a scenario raises nothing. This covers UC4 (no alerts at all), KYC, and a check comparing only one value.
  - **Before a fixture is chosen:** the Cases tab says "Choose the base fixture first: its scenario gives the checks."
  - **A template whose output contract still lists ids:** those ids are the fallback when the dataset gives none. A scenario check outside them is a problem for the template's owner.
  - **The template's own worked examples** (no project): the ids are the ones the example gives, each with `met` (as D-191).
- **Where the per-case checks apply:**
  - **The Cases tab:** lists the case's checks and names the scenario ("The checks of this case's scenario, US-SCN-RM."). The tab and Submit wait until each case has every one of its own checks.
  - **Changing a case's fixture:** keeps only the values the new case's checks take, because another scenario's checks don't apply to it. The trigger result and every other value are kept.
  - **The task checks and the move (D-191):** another scenario's check is refused by name: "credit_count is not one of the checks of scenario US-SCN-RM (…)".
  - **The export:** `task_cases` `expected.outputs.trigger_checks` holds the case's checks in its scenario's order, each as id and `met`. The shape `outputs.trigger_checks[{id, met}]` is unchanged.
  - **AI from my document (D-190):**
    - The request gives each dataset case its checks (`dataset.cases[].checks`). The fit check's case list is unchanged.
    - A proposed value is kept to that case's checks; any other check is named and dropped.
    - The prompt is now `v2-document-draft/4`.
- **Decisions are never a fixed list.** Authoring reads them only from each template's output contract (`decision.enum`):
  - the Cases tab's expected-decision pick list;
  - the task checks;
  - the AI request and its cleaning;
  - the mock author.

  The new UC1 US v2 decisions (`sanctions_specialist_referral` and `duplicate_of_existing_case`) arrive with the new template version, with no code change. Searching the v2 code found no fixed decision list. Old S1–S8 profile help text still names other decision words, and is not used by v2 forms.
- **The UC1 US v2 setup file** (`uc1-us-v2-setup-values.json`) reads with Authoring's own reader at 0 problems. Its new queue `Q-US-SANCTIONS-REVIEW` and escalation rows need no change.
- **No migration. KYC is unaffected:** its forms check nothing.
- **Open:**
  - Studio builds `cases[].scenario` (its third commit) and publishes the UC1 US v2 dataset, deployed on the owner's go.
  - The uc1_us_a2 v1 dataset (live, 60 cases, all P2P) carries no scenarios, and Studio keeps it as published. Under a template with the §9 contract, its cases show "ask the PM" until a version that carries them is used.
  - The keys for the v2 cases (`keys.json`, 230 cases) live outside this repository and were not read. Whether they enter Authoring is the owner's decision (D-192).

## D-194: A task is the job and its cases are the queue; the Admin loads the cases from the case keys; no 120-case limit (owner, 2 Dec 2026 ~21:00–23:00 CST)
- **The owner's decision** (task-is-the-job-standard.md, checked with the bank SME):
  - one task per use case, with no fixed case: the agent works the case assigned to it from the queue, one per run;
  - the rule-computed answer keys go into Authoring as grader-only answers, never agent-visible and never in Studio;
  - every case is graded against its own key (10 per variation, 3 runs each for 3 Dec).
- **The case keys** (`keys-grader.json`, one row per case):
  - An Admin loads the file on the console's task page ("Case keys", `POST /projects/:id/tasks/:taskId/case-keys`, Admin only; PMs and Admins read the summary with `GET`).
  - **The file's contract** (coordinator, 2 Dec 2026 ~23:50 CST; all four use cases follow it):
    - The file is an object: `{"what", "cases": <number of rows>, "samples", "keys": [row, …]}`, with `use_case` optional.
    - A bare list is refused, as is a file without `keys` or whose `cases` differs from the number of rows.
    - **Each row's required fields:**
      - `case_id`, `variant` and `expected_decision` (text);
      - `route` (text, readable);
      - `queue` and `handoff_status` (any text, or null);
      - `decisive_ids` and `critical_controls` (lists of ids; a control given as `{id, …}` is read as its id, and an id given twice is kept once, in its first place);
      - `outputs` (an object of the graded output fields);
      - `sample` (true or false).
    - `rules` (rule and SOP ids, for a rubric that scores cited rules) is read when given.
    - **The RL Gym's run fields** (the coordinator's mapping, 2 Dec 2026, late evening), each optional, null meaning not given:
      - `clock_now`: a local date and time with no offset. It becomes the case's clock (`clock.now`); the time zone is the profile's.
      - `script`: `[{operation_id, call_n, returns: {status, …}}]`, with `call_n` a whole number of 1 or more. It becomes the case's scripted responses, in the file's order. An entry, or its `returns`, that carries `expected`, `key` or `critical_controls` is refused, because the engine must not see a key.
      - `state`: `[{collection, match, fields}]`, with match and fields naming at least one field each. It becomes `expected.state` (UC1 for now: its routing record, for C4).
      - `needs_time_layer`: true or false. A row with true is **held**: it is a case in the approved record (`expected.job.held`) but is not sent to the RL Gym for this run.
    - **Every other field is kept verbatim with the key, grader-only:** `closure_reason`, `scenario`, `also_handoffs`, `linked_case`, `rejected_link`, top-level `trigger_verification` and `trigger_checks`, `amounts`, `reviewer_status`, `source`, `confirmed_by`, `handoff_states`, `needs_time_async_layer` and any other. The load names them back to the Admin, and the audit records them.
  - **Nothing is half-loaded.** The file is refused whole, with every problem by row or case, when a row is malformed, a case id appears twice, a case isn't in the project's bound dataset version (or isn't the bank's when the project has one confirmed profile), or a key fails the checks the task's approval runs: fingerprint, decision allowed by the template's output contract, critical controls of the rubric, the outputs its criterion checks compare (D-191/D-193), rules when the rubric scores cited rules.
  - Stored server-side on the task (`TaskInstance.case_keys`, additive nullable column, migration `20261216000000_task_case_keys`), with the file's name and SHA-256, who loaded it and when, and the dataset alias and version. The same file again changes nothing (audited `task.case_keys_unchanged`); a new file replaces the keys (audited `task.case_keys_loaded`, with the previous file's hash). Keys load only before the task is submitted (send it back first).
- **The task's cases** are built from the keys on the server only:
  - one case per row, in the file's order, held rows included:
    - the dataset's own case as the base fixture, with no change (`JOB_CASE_CHANGE`);
    - its `variant`, and its clock, script and expected state when the key gives them;
    - the key as the expected outcome: the decision, the evidence ids from `decisive_ids`, the critical controls, the outputs and the rules;
    - in `expected.job`: the route, queue, handoff status, `sample`, the hold and every other field (`extra` holds those verbatim).
  - With the template (the coordinator's mapping), the outputs are filled in two places when the key's `outputs` lacks them:
    - the expected decision becomes `outputs.decision` where a criterion check compares `decision` (UC2, UC4);
    - a non-null `closure_reason` becomes `outputs.closure_reason` where the output contract has that field (UC1).
  - A job key's compared output may be null: the RL Gym compares a null. An authored case's null is still a gap.
  - they are merged in at Submit (the task checks), in the integrity check and revalidation, and into the approved record at approval. So the record and its `task_cases` envelope carry every case with its expected values;
  - a job's case problems are the PM's (the keys are the Admin's), listed briefly: ten and a count.
- **What the SME and the agent see:**
  - The SME's task view gets only `jobCases: {count}`, the number of cases the agent runs (held ones aside). No key value is ever sent to the SME app (tested).
  - The Cases tab says the cases come from the case keys and shows none; it is complete with no case typed.
  - The Starting point reads "The case assigned to the agent from the queue, one per run (N cases)" with no work item.
  - The agent's task body is unchanged: it names no case and no key (tested).
- **AI from my document on a job task** (prompt `v2-document-draft/5`):
  - no case picker; a picked case is ignored; the brief carries `job: {count}` and no dataset cases;
  - the fit check reads the document's job-level content: it never refuses for naming no case, several cases, or a case the project doesn't list (D-192's "name the case" doesn't apply);
  - the AI proposes no cases, and any it proposes are left out with a note.
- **No 120-case limit anywhere.** The card's case list (`docCaseChoices`), the AI's case list (`datasetCases`) and the cases a run may pick now hold every case of the bank (UC1: 240). The Cases tab never had one.
  - The keys file's only bound is 10,000 rows, a guard against a wrong file, not a product limit. The console's proxy limits JSON bodies to 1 MB; the keys file's route alone now takes up to 20 MB (the API's own limit for that route), and every other route keeps 1 MB.
- **The export to the RL Gym.** `task_cases` carries every case that isn't held, in the file's order (the queue's), as the RL Gym's import reads it (contracts-e022 §8, confirmed by the RL Gym on 2 Dec for "task = the job"):
  - `case_ref` with its SHA-256, `change`, `variant`, `clock: {now}` and `script: [{operation_id, call_n, returns}]`.
  - `expected`: `decision`, `evidence_ids`, `state`, `critical_controls` as `{id, text}`, `rules` and `outputs`.
    - For a job case, `outputs` holds every output-contract field the key gives, nulls written out. A compared by_id list is in its scenario's order (D-193). A field outside the contract is left out, because the RL Gym refuses it.
    - An authored case keeps only the compared fields, as before.
  - The RL Gym refuses every other expected part ("expected.X is not read by any grader"). So `route`, `queue`, `handoff_status`, `sample`, the hold and the kept fields are not sent. They stay with the approved record (`expected.job`, grader-only), as the coordinator's mapping says.
  - Today's four files: UC1 runs 230 of its 240 cases, UC2 135 of 170, UC3 120 of 150 and UC4 160 of 200. The rest are held.
- **Not changed:** a task without keys works as before (fixed case, D-192). KYC and Marketing are unaffected (no Cases section, no keys).
- **Open:**
  - **Held cases.** These are the rows that need the time layer. They wait for it: in the approved record, not exported. Sending them later needs the export to change, and the task to be approved again.
  - **`call_n: "*"`.** The RL Gym reads it, but Authoring's case checks take whole numbers only. No file uses it today.
  - **Output fields outside the template's contract are not exported.** Example: UC1 v2's contract has no `closure_reason` or `linked_case_id`. They go only if v3's contract has them.
  - **`case_ref`** is the dataset version bound at load time. Studio's v3 release is pending.
  - **A rubric that scores cited rules.** If the task's rubric does, each job case needs `rules`, which the keys files don't carry today.
  - **If the project's dataset binding changes after the keys are loaded,** load the keys again: each case's fixture is the version bound at load time.
  - "Move to the newer version" checks a job's cases as its approved record holds them (keys included); a key the newer template refuses sends the task back, and the Admin loads corrected keys. Not adapted further tonight.
  - The SME's judging screen for the sample cases (Correct / Change / Exclude) is not built (owner: not needed for 3 Dec).

## D-195: A rule the SME's document doesn't cite gets its source page / clause and applicability rationale from the published rule library, as a marked proposal (owner, 3 Dec 2026)
- **Why:** on UC1 v3's TSK-001, every applicable rule the card proposed failed the tab's checks: "Source page / clause: required" and "Applicability rationale: required" (9 rules). There were two causes.
  - The card built each citation from the identity sub-fields only. The rule's place and words were never set, and what the AI wrote (applies to, rationale, exception) was dropped.
  - Documents often don't say where a rule comes from or why it applies.
- **The owner's go,** relayed by the coordinator on 3 Dec: "fix the issue in Authoring. I will enter manually." The owner is typing TSK-001's 9 locators and rationales by hand. This change doesn't touch that task's draft.
- **The rule (owner):**
  - When the uploaded document doesn't state a rule's source or applicability, the card proposes them from the project's published rule library: the rule's source becomes Source page / clause, and its `applies` becomes Applicability rationale.
  - Each one is a proposal with a "From the rule library" chip. The SME marks it Correct, Change or Exclude like any other. Nothing is filled silently (E-023).
  - Where the document cites the rule, its page and words come first.
- **What the card proposes for each applicable rule** (a task-level rules section, cited by identity, D-171):
  - Every sub-field that "Add rule" gives the item, the template's own included.
  - **Identity:** the rule id, its newest version in the library revision and that version's text SHA-256 (as before).
  - **Source page / clause:** the document's page or heading, when the AI gives one for the rule.
    - Otherwise, the library's: the source document's title and the rule's place in it, written exactly as "Add rule" writes it. That code is now shared (`citationLocatorText`).
  - **Quotation:** the document's words, when given. Otherwise the library's quote, else the rule's requirement text (as "Add rule").
  - **Applies to, Applicability rationale and Exception:** the AI's, from the document.
    - When the rationale is empty, the card uses the rule's own "applies when": its annotation's (as the rule picker shows it), else its applicability in words. A design import's `applies` is its condition, and a universal rule reads "Always applies".
    - It is read from the project's latest published rule set, for the same rule version. The library revision itself doesn't carry applicability.
  - **What the library gave is recorded:** a library source on the item (`{kind: "library", ref, quote?, fills: [...]}`). The card shows it as a "From the rule library" chip, marks each such value "(from the rule library)" and shows the quote.
    - The model can't claim the library: a library source from the model is read as "the document".
  - A rule missing from the library view gets nothing filled. The SME fills it on the tab.
- **A changed rule on the server:** the proposal's place and words stay (they are locked, as on the tab), and the SME's notes are taken. The card offers no Change control for a rule, as before ("Change it on the tab after applying").
- **The prompt is `v2-document-draft/6`.**
  - It asks for a rule's place, words and rationale only as the document gives them. Otherwise it asks for the rule as the source and an empty rationale, so the library's are proposed instead.
  - The mock model follows it.
- **On UC1 v3's real library (read-only dry run):** all 9 rules get a library place and a rationale. For example:
  - PIL-CLS-01: "Design import: NB-US rules · document version 1: line 10; characters 414-562", rationale "No material concern remains".
  - PIL-TRG-US-01: "… line 5; characters 152-281", rationale "Every US-SCN-06 alert".
- **Not changed:**
  - No migration.
  - The Applicable rules tab, its checks, the export, and KYC and Marketing are unchanged.
- **Open:** for a rule the document cites, Source page / clause is the SME document's place, not the policy's. That follows the owner's "keep the document's page and quote first". The library's place is one Remove and "Add rule" away on the tab.
- **Tested:**
  - **API (`e027-document-draft`):**
    - Two route tests. A document with no rule citations: the rule is judged Correct, applied, passes the tab's checks and is saved. A cited rule: the document comes first, and a Change keeps the place and words locked.
    - Five pure tests: a silent document; a cited rule, part by part; the model can't claim the library; the prompt; `appliesWhenOf`.
  - **SME app:** the chip and the preview.
  - **Mutation check:** with the library fill switched off, 4 of the D-195 tests fail.
  - **Read-only dry run on UC1 v3's real library:** all 9 rules filled.
  - **Gates:** run with D-196 (below).

## D-196: The card proposes one decision point per conditional SOP; a task's rubric starts from the template and is saved; only the template sets a criterion's grader kind (owner, 3 Dec 2026)
- **Why:** three problems on UC1 v3's TSK-001, relayed by the coordinator on 3 Dec. Each was checked read-only on the serving database.
  - **Decision points.** SOP v0.3's step 1 leads to ESC-03 and US-SAN-REVIEW, so the check said "Conditional SOPs: no decision point leads to US-SAN-REVIEW".
    - The card's run (ca9619ca) proposed 7 points, one SOP each. Step 1 got ESC-03 only.
    - Nothing was dropped after the model answered: the model merged.
    - There was no step-6 point for ESC-04: the model put ESC-04 on step 2.
  - **Rubric.** The tab showed pass mark 75 and CF1–CF4, but the checks said "Rubric: add the criteria", "the pass mark is required" and "CF1…CF4 must be in the rubric".
    - The tab showed a start it never saved (a display default) until the SME edited the rubric, and that start had no criteria.
    - The card proposed no criteria. Its note says the document has no rubric, so nothing was dropped.
  - **Grader kinds.** The RL Gym found field_match for C2, C3 and C4 in export exp-ab0c6d962e57f921.
    - "Add a criterion" gave every new criterion the template's first grader kind, which is field_match for UC1 v3.
- **The owner's go,** typed in the coordinator session: "we should also fix authoring if it needs fix". It ships in one commit with D-195, with tests, not pushed and not deployed.
- **What changed:**
  - **Decision points (the card).** A decision point leads to one conditional SOP.
    - When the model gives a step several SOPs (a list, or ids run together such as "ESC-03, US-SAN-REVIEW"), the card makes one point per SOP, each with the same step, rule and record.
    - In run-together text, only words shaped like an SOP id count.
    - An SOP that isn't one of the proposed conditional SOPs is left out and listed, as before.
    - The prompt now asks for one point per SOP, so every conditional SOP is reached.
  - **The rubric's start (shared, `rubricStartV2`).**
    - One criterion per criterion of the template's scale, when the scale fixes how many: C1…Cn, at the scale's points and award.
    - The project's pass mark, else the template's.
    - The template's critical failures, then the project's own (not when the template sets every control and its check).
    - Criterion text starts empty. The SME writes it, or judges the card's proposal.
  - **The SME screen saves the start.**
    - An editable task with an empty rubric gets the start, saved by autosave, as with the single bank profile (E-027 §2).
    - A rubric with a pass mark or critical failures but no criteria (as saved before this fix) gets the scale's criteria only.
    - Anything else the SME wrote stays, and nothing removed comes back. A read-only task is never changed.
  - **Grader kinds.**
    - A criterion the template checks itself (D-191: UC1 v3's C1) gets the check's kind.
    - Any other criterion has no kind until the SME picks one under "Graded by". Until then the checks say "choose how it is scored".
    - "Add a criterion" takes the first free id and picks no kind.
    - The card proposes the template's kind for a criterion the template checks; for any other, a kind the template allows, or none. The mock model gives none.
  - **The card's criteria go onto the rubric by id** (`applyDocItems`), onto the template's start when the rubric is empty.
    - An excluded criterion keeps its place, so the rubric keeps the scale's count.
    - A kept criterion that leaves its kind open keeps the rubric's.
    - A new id is added at the end.
    - The pass mark and critical failures fill as before.
  - **The prompt** is still `v2-document-draft/6` (same commit as D-195).
    - It says the rubric's criteria are the template's, C1 to Cn, written from the document's procedure even when the document has no rubric.
    - The brief's scale names the criteria the template checks (`criterionChecks`: id, kind, summary).
- **Who can change a grader kind:** the SME, on the Rubric tab under "Graded by", for every criterion the template doesn't check. The Admin console shows the rubric but can't edit it; the Admin sends the task back.
- **Open:**
  - UC1 v3's released template doesn't declare the design's kinds for C2 (evidence) and C4 (state), or the names of C1–C4. It checks only C1 (`criterionChecks`).
  - Pre-filling those needs the template to declare them, which is a Studio change: every template change goes through Studio. Until then the SME picks C2–C4's kinds.
- **Where it applies:** only templates with a Rubric tab. On the serving stack (read-only check, 3 Dec) those are AML UC1 v1–v3, AML UC2 v1 and the TEST AML UC2–UC4 templates. KYC has no Rubric tab, and Marketing isn't a template with tabs.
  - After a deploy, opening an editable task with no criteria saves the start. On the serving stack today that means 7 assigned or in-progress UC1 v1/v2 tasks.
  - UC1 v3 has only TSK-001, which is accepted.
- **Not changed:**
  - No migration.
  - The tab's checks and the export.
  - TSK-001 (accepted, read-only).
- **Tested:**
  - **Shared (`d196-rubric-start`, 5 tests):** the start; the checks on the stored start; a new criterion; the fill; the card's merge by id.
  - **API (`e027-document-draft`, 2 tests):**
    - One point per SOP: ids run together, a list, an unknown id, another letter case. Every SOP is then reached.
    - The criteria's kinds, with the brief and the prompt. The mock gives no default kind.
  - **SME app (`e021-sections-editor`):** 2 new tests and 1 updated.
    - An empty rubric shows C1–C4, with C1 checked by the template and C2–C4 on "Choose…".
    - A written rubric stays as written.
  - **Mutation check:** undoing any of the five fixes fails a new test. The five fixes are the merge, the default kind, the tab's start, the split, and the template's kind.
  - **Read-only dry run on UC1 v3's released template:** the start is C1–C4 × 25 (C1 field_match), pass mark 75, CF1–CF4. Only the text and C2–C4's kinds are left for the SME.
  - **Gates** (forge-v2-aml, private test database):
    - API: 163 files, 1,708 passed, 6 skipped.
    - Shared: 44 files, 586 passed.
    - SME app: 27 files, 191 passed.
    - Console: 77 files, 385 passed.
    - `pnpm -r typecheck`: clean.
  - **Not exercised:**
    - Saving on open, in a browser. The SME app's tests have no DOM, so the effect doesn't run in them; the effect's logic is the tested `rubricFillV2`.
    - A live model run with the new prompt.

## D-197: C2's help text ("found the data", E-032), and what UC2–UC4 need from Authoring before the code freeze (owner, 3 Dec 2026)
- **Why:** the owner's decision of 3 Dec, relayed by the coordinator: one build round covers UC1–UC4, then the code freezes. The owner then authors UC1, UC2, UC3 and UC4 through the document route, with no code changes in between. Authoring was asked to make sure the one deploy holds:
  1. 2df85e49 (D-195, D-196);
  2. C2's help text for E-032;
  3. anything UC2–UC4's templates need that the UC1 path didn't exercise.
- **What changed: C2's help text.**
  - `GRADER_KIND_HELP` and `graderKindHelp` (shared) say what a grader kind checks, in the expert's words. Only evidence has one, in E-032's terms: "Found the data: the decisive records were returned by a query or screen before the answer, and before declaring a gap the agent searched where the missing record would be."
  - It follows the kind, not the id. It shows beside any criterion the author grades by evidence: C2 in UC1, UC2 and UC4. UC3's C2 is the amounts (field_match), so it has none.
  - **SME Rubric tab:** "How it is graded: …" under "Graded by".
  - **Reviewer's read view** (the PM in the console, the expert reviewer): under the kind in the "Graded by" column.
  - A criterion the template checks itself shows the template's own summary instead, as before (D-191).
  - Nothing new goes to the RL Gym: it grades by kind, and the export is unchanged.
- **The UC2–UC4 check (read-only).**
  - **What could be read:**
    - the released templates in Authoring, with their worked examples: UC1 v3, UC2 I01-US v1 (released 3 Dec 10:57 CST), TEST UC2/UC3/UC4;
    - the four keys files the design runs copied to Authoring's keys-in: UC1 e8756fd6, UC2 1f1965e5, UC3 e4c53d9f (v3), UC4 c4c326f5 (v3);
    - the design runs' v3 and v4 notes.
  - **Not readable:** the UC3 and UC4 v4 bundles. Studio's API answers 401 to reads, and the design runs' folder is off-limits to this session.
  - **The card, dry run** (each worked example given as the model's answer, through the card's post-processing, applied to an empty task):
    - UC1 v3: 30 items, 0 differences.
    - UC2 I01-US v1: 29 items, 0 dropped, 0 differences. That covers 11 decision points over 6 conditional SOPs, steps with several SOPs, points with a rule only, and records naming H02 and H03.
    - UC2 in job mode: the proposed cases are left out, as D-194 says.
    - TEST UC2, UC3 and UC4: 8 items each, 0 differences.
  - **Keys:** all four files load with 0 problems (240, 170, 150 and 200 rows).
    - The scripts include approval.request, report.submit, submission.lookup, evidence.request, and handoff.send at call 2. Answers with members beyond status go whole.
    - UC3's 15 report fields, 8 of them nullable, go with the nulls written out.
  - **The v4 shapes** (from the notes, with TEST values): E-032's `expected_search`, UC4's provisional `time_layer`, and answers as objects with error and case ids.
    - All of them load.
    - `expected_search` and `time_layer` are kept with each case in the approved record, grader-only. The export doesn't send them: they aren't in the RL Gym's task_cases contract.
    - The Admin's load message lists them as "not sent to the RL Gym".
  - **More than one conditional SOP:** covered by D-196 (one point per SOP). UC3's five are now pinned by a test.
  - **UC3's worked example** gives the primary SOP (RPT-01) to a step with no conditional SOP.
    - A decision point leads to a conditional SOP (contracts-e022 §7). So the card keeps the point without an SOP and says so, and the check says the same for a typed one.
    - The primary reaches the agent in full anyway. Not changed.
  - **Time-layer fields on the task form:** none in any released template. The notes put the time layer in the keys (`clock_now`, `time_layer`) and in Studio's environment (`available_at`).
    - If Studio adds a form field for it, the field must use one of Authoring's 12 field types, or Authoring refuses the release ("unsupported field type").
    - A date field holds YYYY-MM-DD. A date and time would be text.
- **Open: the coordinator's call, before the freeze.**
  - **E-032's `expected_search` and UC4's `time_layer`:** if the RL Gym grades them from Authoring's export, the task_cases contract needs their field names.
    - The RL Gym's import checks each case's key parts and refuses output fields outside the contract.
    - Whether it takes these two is its contract's call, so Authoring doesn't send them.
  - **The UC3 and UC4 v4 bundles:** a copy without keys in the shared notes folder, or a release to Authoring, would let the card's dry run cover them.
- **Not changed:** the card, the prompt (`v2-document-draft/6`), the export, the keys contract and the checks. No migration.
- **Tested:**
  - **Shared (`d197-grader-help`, 2 tests):** the evidence help in E-032's terms, the only kind with one; `graderKindHelp` gives nothing for other kinds, an unchosen kind, or inherited names.
  - **API (`d197-uc2-uc4-shapes`, 2 tests):** the v4 key shapes load; answers and nulls are exported; the search and time layer stay with the record; a held row waits.
  - **API (`e027-document-draft`, 1 test):** five conditional SOPs are each reached, and the primary on a step is left out and said.
  - **SME app (`e021-sections-editor`, 1 test):** the evidence help sits on C2's row only, not on the template's C1 or on other kinds.
  - **Console (`d191-criterion-checks`, 1 test):** the read view shows the help beside an evidence criterion only.
  - **Mutation check:** undoing any of the three changes fails a new test. The three are the SME tab's help, the read view's help, and the own-name guard in `graderKindHelp`.
  - **Gates** (forge-v2-aml, private test database):
    - API: 164 files, 1,711 passed, 6 skipped.
    - Shared: 45 files, 588 passed.
    - SME app: 27 files, 192 passed.
    - Console: 77 files, 386 passed.
    - `pnpm -r typecheck`: clean.
  - **Not exercised:** the help on a live screen in a browser (the apps' tests render without a DOM); the real UC3 and UC4 v4 bundles.

## D-198: Each case's clock and script come from its dataset version (Studio v6, the time layer); a PM may override one case's script for one task (owner answer 5(a); Studio's route agreed 3 Dec 2026)
- **Why:**
  - Studio v6 adds a time layer to a dataset. Each case has a clock (`clock_now`) and a v2 script: what each tool answers, call by call, and what changes later.
  - The owner's answer 5(a): scripts have one source, the dataset. A PM may override one task's case.
  - Studio's proposal (studio-v6-contracts-proposal, draft 2 §5) was agreed on 3 Dec, with five asks. The plan is authoring-v6-scripts-plan.md, rev 3.
  - Studio's build session answered the asks the same day and built the route, with case-script.v2.schema.json, on its branch forge-v2-studio-e014 (not pushed or deployed). A third commit aligns Authoring with what Studio built.
  - The coordinator gave the go under the owner's one-build approval (3 Dec), with one additive migration, in the same deployable set as 2df85e49 (D-195, D-196) and de7838c7 (D-197).
- **Manifest pins.**
  - The dataset_version receiver takes two optional members per case: `script_sha256` (64 hex) and `clock_now` (a date and time with its offset).
  - A version that pins either gets a `StudioCaseScripts` row, `waiting`. Receiving never calls Studio back.
- **Fetch, check, keep.**
  - **The worker** (`case-scripts-load`, every minute) asks Studio for each waiting version: `GET /api/v1/content/dataset_version/{alias}/versions/{version}/case-scripts`. It backs off 1, 2, 4 … minutes, at most an hour.
  - **The check.** Studio's answer is checked against the manifest:
    - the alias and version;
    - each case once, and in case_ids;
    - each pinned script served, hashing (JCS SHA-256) to its pin;
    - a served clock_now equal to the pin;
    - no script the manifest doesn't pin;
    - no member named answer, expected, key or keys;
    - each served script by the rules of Studio's case-script v2 schema (members it doesn't name aside).
  - **The outcomes:**
    - **`loaded`** when all of it holds. That is final: the pins never change, so Studio isn't asked again.
    - **`refused`** on any mismatch. Nothing of the answer is kept.
    - **`waiting`**, with the reason, while Studio is down or doesn't serve the scripts. Any answer that isn't a success (401, 403, 404, 409 `HASH_MISMATCH`, a 5xx, no answer) keeps the version waiting, and the note gives Studio's status and message: "Studio answered 409: …". The worker tries again; a PM can load it again.
  - **By hand:** a PM or Admin can load a version again from the task page. It's an audited, idempotent command, and Studio is called outside the transaction. A load never sets back a version loaded meanwhile.
- **One source.**
  - **Where it applies:** wherever a task is checked (submission, the approval re-check), recorded (the approved record) and exported. It covers each case whose fixture's version is loaded.
  - **Its clock** is Studio's clock_now as a local time of the task profile's time zone. The offset is dropped only when it is that zone's offset at that moment. Otherwise the case gets no clock, and the task's checks name it as Studio's to correct.
  - **Its script** is the PM's override for this task, else Studio's, exactly as served.
  - **A typed clock or v1 script** on such a case is dropped.
  - **A case on a version without the time layer** is unchanged.
- **Export.**
  - task_cases sends the v2 script verbatim as `script`. Its JCS hash is the manifest's pin.
  - The clock goes as `clock: {now}`, local. The RL Gym sends the zone at reset.
- **The PM's override.**
  - **Who and when:** a PM or Admin sets or clears one case's script for one task, before the task is submitted (`PUT` / `DELETE /projects/:id/tasks/:taskId/case-scripts/:caseId`).
  - **It's checked whole:**
    - Studio's case-script v2 schema, with only the members it names;
    - Authoring's limits on top: a call that says something, a delay of at most 100,000, at most 200 scripts, 50 calls per script and 20 later changes per call, and text sizes;
    - the template's tools, and none the template refuses;
    - no answer-key members;
    - at most 100,000 characters.
  - **Every request is audited:** `task.case_script_overridden`, `task.case_script_override_cleared`, and `task.case_script_override_unchanged` for a no-op.
  - **Where it's stored:** on the task, in `TaskInstance.case_script_overrides`.
- **Keys (D-194) with the time layer.**
  - A key's `script` is set aside: the dataset's is used.
  - A key's `clock_now`, when given, must be the dataset's clock (local).
  - The scripts must have loaded before the keys load.
  - The Admin's message says which fields are sent and that clocks and scripts come from the dataset.
- **The key parts the RL Gym's graders read** (its one build for UC1–UC4, rlgym-onebuild §5; relayed by the coordinator with the owner's go on 3 Dec, after the first commit; folded into this build as a second commit).
  - **Sent with each job case's expected values, verbatim from the keys row** (`KEY_PARTS_SENT`):
    - `expected_search`: E-032, read by C2's searched_before_gap at its default path. Not `expected.search`.
    - `outputs_allowed`: `{output field: [the other values the case allows]}`, read by a field_match entry's `allowed_from_key` (G1; UC2 C3's edd_request).
    - `h05_answer`: UC2, read by CF7's `when: {field, in, source: "key"}` (G2).
    - `phases`: `[{phase, clock, …the parts that phase changes}]`, the phased key (UC4's `time_layer` becomes this in its keys file).
  - **Nothing else of a row is sent.** The RL Gym's import refuses a part no grader reads, so `time_layer`, `h04_send`, `handoff_states`, `closure_reason` and the rest stay with the key, grader-only. The Admin's load message names both lists.
  - **Never a script inside `expected`.** The import refuses `expected.script`. A case's script goes beside its expected values: the dataset's v2 script (or the PM's override) with the time layer, else the key row's v1 list.
  - **Checked when the keys load,** naming the row, because the RL Gym would refuse the case:
    - `expected_search` in the shared UC1–UC4 shape: `[{table, where: {column: text, number or true/false}, would_find?, ids?, phase?}]` (`why` is still allowed), or one such object. The design notes' `{table, condition, finds}`, a where written as SQL, and `deciding` / `record_ids` are refused.
    - `outputs_allowed`: an object of lists, naming output-contract fields only.
    - `phases`: a non-empty list. Each entry has its `phase` and its `clock`, and its `outputs`, when given, name output-contract fields only.
    - `h05_answer` isn't checked: it is the template check's to read.
  - **The template's checks keep their params as Studio writes them:** C2's found_decisive / searched_before_gap, C3's `allowed_from_key`, CF5's `mode: at_most_once` with `resend_after`, and CF7's `when` on a key field. A check's params are an open object.
    - A control goes to the RL Gym with its check verbatim (A1), in the rubric and in the declared scale.
    - A checked criterion is bound by its kind. Its check stays on the template the RL Gym pins (D-191).
  - This supersedes D-197's "not sent" for expected_search. The first commit's check, `{table, where: {column: text or number}, why?}`, would have refused UC3's and UC4's new keys.
- **The task's checks add:**
  - scripts not loaded (the PM's to fix: load them again);
  - scripts refused (Studio's);
  - a clock that isn't a time in the profile's zone (Studio's);
  - every case script's tools (the dataset's: the template's to fix; an override: the PM's).
- **Screens.**
  - **SME, Cases tab:** a time-layer case shows its timeline, read only:
    - now, in the profile's zone, and the horizon;
    - what arrives later. A scripted reveal (`revealed_by: {operation, after}`) reads "revealed 2 hours after evidence.request, at the earliest", because its time is the earliest the reveal can come. A record that also arrives on its own is listed again at that time;
    - what is restricted, with its label, and its scope when that isn't plain `restricted`;
    - the scripted outcomes, in plain words, with an override marked. An empty call (`{}`, which the schema allows) reads "answers from the case's records".

    Its clock and scripted responses aren't typed. A job lists its cases with their variants, and each opens its timeline.
  - **Console task page: a "Case scripts" panel** (PMs and Admins):
    - each version's state, with "Load the scripts again";
    - each case's clock and the dataset's script;
    - the override editor (JSON), before submission.
  - **Reviewer's read view:** each case's timeline (compact) in the Scripted outcomes column. A typed clock isn't shown for such a case.
- **Migration (additive): `20261217000000_studio_case_scripts`.**
  - A new table, `StudioCaseScripts`: one row per dataset version that pins scripts.
  - A nullable column, `TaskInstance.case_script_overrides`.
  - The table owner gets UPDATE on `StudioDatasetVersion`'s id column only. The new foreign key's check locks the referenced row as the owner, and a non-superuser owner (Cloud SQL) has had UPDATE on that append-only table revoked. This is the same fix as 20260927200000_append_only_fk_check. The append-only trigger still rejects every UPDATE and DELETE.
  - No existing row changes.
- **Decided here:**
  - **The route's path** follows Studio's other content reads. Studio built it so (3 Dec): `GET /api/v1/content/dataset_version/{alias}/versions/{version}/case-scripts[?case_id=]`, answering `{alias, version, time_layer, cases: [{case_id, clock_now, script_sha256?, script?, timeline?}]}`.
  - **`expected.expected_search`, not `expected.search`:** the RL Gym's default path.
  - **A fixed list of sent key parts,** the four the RL Gym named, not every key field a template's check might read. The import also takes any key field a template check reads (a `when` field, a key or allowed_from_key path); adding one is a one-line change.
  - **A key's `script`** is ignored, not refused, in a time-layer version. A key's `clock_now` must match the dataset's.
  - **`loaded` is final.** A `refused` version is tried again only at a PM's or Admin's request.
  - **Both script checks follow case-script.v2.schema.json** (Studio shared it on 3 Dec).
    - **Studio's own script is checked by the schema's rules alone,** so a version Studio's import takes isn't refused here, beyond two checks: a horizon must be a real date and time, and text mustn't be only spaces. The schema takes an empty call, a delay of 0 or of any size, match values of any JSON type, and any number of calls or length of text.
    - **A PM's override is checked by the schema plus Authoring's limits** (see The PM's override).
    - The first commit's check was stricter than the schema (a delay from 1, a call that says something, scalar match values, size limits). It would have refused versions Studio may publish.
  - **Every answer from Studio that isn't a success keeps the version waiting.** Only an answer that disagrees with the pins or the schema refuses it. A 409 `HASH_MISMATCH` is Studio's to fix, and it is shown, not hidden.
  - **Peers (Studio's D1, 3 Dec):** a case body may carry an optional `peers` block, `{collections: {party, account, role}}`. Authoring never fetches, validates or shows case bodies: only the manifest's per-case hash passes through to the RL Gym. So nothing changes, and an SME never sees peers as the case's records.
  - **The SME's task context** carries each version's scripts and timelines (they hold no answers). The agent's view gets the dataset only when some version has the time layer.
- **Answered by Studio (3 Dec; built on its branch forge-v2-studio-e014, not pushed or deployed):**
  1. clock_now is on every case.
  2. A case with no script gets its clock_now and timeline (no script or script_sha256). A version without the time layer answers `{alias, version, time_layer: false, cases: [{case_id}]}`.
  3. **Identity:** the service headers (`X-Tenant-Id`, `X-Actor-Id`, `X-Actor-Kind: service`, `X-Actor-Roles: service`), which Authoring's client sends, or the RL Gym's bearer. A `STUDIO_INBOX_KEY` bearer without the headers gets 401.
  4. 404 for an unknown alias, version or case_id (or another tenant's). 409 `HASH_MISMATCH`, serving nothing. No 5xx.
  5. Times are in the case's bank zone (the timeline gives it as `time_zone`); business days follow the bank's calendar.

  Studio's timeline also gives a scripted reveal as `revealed_by: {operation, after}`, where `after` is a case-script delay. That entry's `at` is the earliest the reveal can come (the operation called at the case's now, plus the delay); a record that also arrives on its own is listed again at that time, without `revealed_by`. The timeline also gives a restricted record's `scope` and `label`. Authoring keeps and shows them.
- **Open:**
  - **The deploy's environment:** the API and the worker need `STUDIO_TENANT_ID` and `STUDIO_ACTOR_ID`, else Studio answers 401 and every time-layer version stays waiting. If Studio lists Authoring's actor in `UTILITY_SERVICE_ACTORS`, that entry's routes must include this one, else 403.
  - **The RL Gym:** its import must take the four key parts in `expected` and a v2 `script` object in task_cases.
  - **Studio: the templates' checks must carry the params** (step 2 of the RL Gym's four): C2, UC2 C3's `allowed_from_key`, CF5's `at_most_once` / `resend_after` and CF7's `when`. That is a template release in Studio. A project gets it when it moves to that template version.
  - **Key fields a template check may read that aren't sent:** UC3's `handoff_states`, and UC4's `approval`, `expected_stake` and `outcome_confirmed_by`. If a grader reads one, it joins `KEY_PARTS_SENT`.
  - **Design and Studio:** the UC2–UC4 keys files must use these shapes (their sessions are fixing them). The notes' `{table, condition, finds}` and where-as-SQL-text are refused at load.
  - **Until Studio's route is deployed,** a version that pins scripts stays `waiting`. Its tasks can't be submitted and say why; the PM can load them again.
- **Not changed:**
  - Existing templates, versions, approvals, records and exports.
  - A dataset version without pins behaves exactly as before.
  - The keys contract, apart from the shape checks of the four sent parts.
- **Tested:**
  - **Shared (`d198-case-scripts`, 14 tests):**
    - the v2 shape, strict and lenient: refused members, delays, tools, operations the template refuses, a template with no tools;
    - overrides;
    - `caseClockLocal`: winter, the DST gap, Kolkata, Z and UTC, an unknown zone;
    - one source (`withDatasetCaseScripts`): the dataset's script, an override, and no change without the time layer, while waiting or on another version;
    - the checks' owners and messages;
    - E-032's shape;
    - the keys' time-layer rules;
    - the timeline in words, and its view.
  - **API (`d198-case-scripts`, 4 tests):**
    - The receiver, the worker's backoff, a refused version, the PM's load (idempotent, final once loaded), 404 and 409.
    - An authored task from waiting to export:
      - submission blocked while waiting;
      - an override checked, audited, cleared, and a no-op audited;
      - 409 after submission;
      - the record and task_cases carry Studio's script verbatim, the clock local, and the override.
    - A job's keys: too early, an off clock, a v4 search shape, then loaded with the scripts set aside; the job's cases with variants; expected_search exported.
    - A version without the time layer: as before.
  - **API (`d197-uc2-uc4-shapes`, updated):** expected_search is sent as `expected.expected_search`, and the design notes' v4 shapes fail E-032's check.
  - **SME app (`d198-case-timeline`, 6 tests):**
    - the timeline, with no clock input or script editor;
    - version 1 typed as before;
    - an override marked;
    - still loading;
    - moving a case to a time-layer fixture;
    - a job's case list.
  - **Console (`d198-case-scripts-panel`, 5 tests):**
    - the panel loaded, waiting, refused, locked and not applying;
    - an off-zone clock;
    - the keys' load message;
    - the read view's timeline and its hidden typed clock.
  - **The append-only test (M6)** caught the new foreign key into StudioDatasetVersion. The migration now grants the id column (see Migration), and the test lists the table.
  - **Mutation check:** 9 of 9 breaks fail a test:
    - the pin's hash check;
    - a typed clock kept;
    - the v1 script exported;
    - an override after submission;
    - the keys' clock compare;
    - the override's strict shape;
    - the SME's clock input;
    - the waiting problem;
    - expected_search's export.
  - **Migration:** applied on the private test database. The id grant was added afterwards and run there by itself, with the checksum brought in line. `prisma migrate status` is up to date. Prisma's diff shows nothing of D-198's; the only diffs are five older names.
  - **Gates** (forge-v2-aml, private test database):
    - API: 165 files, 1,715 passed, 6 skipped.
    - Shared: 46 files, 602 passed.
    - SME app: 28 files, 198 passed.
    - Console: 78 files, 391 passed.
    - `pnpm -r typecheck`: clean.
  - **Not exercised:** Studio's real route (mocked); the screens live in a browser.
  - **Second commit (the RL Gym's key parts):**
    - **Shared (`d198-key-parts`, 2 tests):**
      - the four parts are sent verbatim (a null or false too), in order, and nothing else;
      - outputs_allowed and phases are checked: contract fields, lists, each phase's phase and clock, and a phase's outputs.
    - **Shared (`d198-case-scripts`, updated):** expected_search's one-build shape is accepted (would_find, ids, phase, a true/false where); the design notes' shapes are still refused.
    - **API (`d198-key-parts`, 1 test, pure):**
      - a template whose checks carry the one build's params is accepted and kept as written;
      - a job case sends the four parts verbatim, nothing else of its row, and no script inside expected;
      - CF5's and CF7's checks go verbatim in the rubric and the declared scale;
      - C2 and C3 are bound by kind, their checks left on the template.
    - **API (`d198-case-scripts`, the job test, updated):** through the keys route to the approved export:
      - the parts verbatim;
      - outputs_allowed naming a non-contract field refused at load;
      - time_layer and h04_send not sent;
      - no script inside expected.
    - **Console (`d198-case-scripts-panel`, updated):** the load message names the four parts sent and what stays.
    - **Mutation check:** 9 of 9 breaks fail a test:
      - phases not sent;
      - h05_answer not sent;
      - would_find refused;
      - a true/false where refused;
      - outputs_allowed's contract check off;
      - a phase's clock not required;
      - the export dropping the parts;
      - the export sending every extra field;
      - the load skipping the part checks.
    - **Gates** (forge-v2-aml, private test database):
      - API: 166 files, 1,716 passed, 6 skipped.
      - Shared: 47 files, 604 passed.
      - SME app: 28 files, 198 passed.
      - Console: 78 files, 391 passed.
      - `pnpm -r typecheck`: clean. A first run caught a type gap (the sent parts typed as a plain record), fixed before these gates.
    - **Not exercised:** the RL Gym's import of these parts (not run here); the new UC2–UC4 keys files (not delivered yet).
  - **Third commit (Studio's route as built, and its shared schema):**
    - **Shared (`d198-case-scripts`, 15 tests, updated):**
      - Studio's own script is checked by the schema's rules. It takes an empty call, a delay of 0 or over 100,000, match values that are objects, a horizon without seconds or with a 3- or 12-digit fraction, field values that are null, numbers or true/false, long text, and 51 calls;
      - a PM's override still refuses the empty call, the large delay, the long text and the 51 calls;
      - both refuse what the schema refuses: a fraction without seconds, a match that isn't an object, an empty reply or outcome, a nested field value, a reveal without its id, and a later change that changes nothing;
      - answer-key members are refused deep inside a match;
      - the timeline keeps the bank's zone, `revealed_by`, and a restricted record's scope and label. It leaves out members it doesn't name, and blank ones;
      - an empty call reads "answers from the case's records";
      - the view shows the reveal's call, a restricted record's label, and a scope other than plain `restricted`.
    - **API (`d198-studio-route`, 4 tests, pure):**
      - the route, and one case_id, encoded;
      - the service headers, and a bearer key beside them;
      - Studio's 409 `HASH_MISMATCH`, 404, 401 and 403 come back with their status, code and message;
      - Studio's answer as built (time_layer, the version as text or a number, a case with only its clock and timeline) is verified and kept as served;
      - refused whole: an answer without the time layer while the manifest pins scripts, and a pinned script the schema refuses.
    - **API (`d198-case-scripts`, updated):** the mock answers as Studio's route is built. The stored and shown timelines keep the zone, `revealed_by`, and the scope and label.
    - **Mutation check:** 19 of 19 breaks fail a test:
      - Studio's script: Authoring's limits applied to it, an empty call or a zero delay refused, a match value that is an object refused, an empty reply taken, a field value of any kind taken, the fraction capped at 9 digits;
      - an override: no cap on its delay, and its delay message without the cap;
      - the timeline: the zone, `revealed_by`, the scope or a restricted record's label dropped, and an empty call in no words;
      - the view: a plain `restricted` scope shown; the reveal's call, a restricted record's label, or a labelled record's id not shown;
      - the verifier checking Studio's script as strictly as an override.

      One more break, the regex taking a fraction without seconds, changes nothing: the date check refuses that horizon too.
    - **Gates** (forge-v2-aml, private test database):
      - API: 167 files, 1,720 passed, 6 skipped.
      - Shared: 47 files, 605 passed.
      - SME app: 28 files, 198 passed.
      - Console: 78 files, 391 passed.
      - `pnpm -r typecheck`: clean.
    - **Not exercised:** Studio's real route (its build isn't deployed; the tests use the answers its build session gave); the screens in a browser.
  - **Fourth commit (`revealed_by` as Studio built it):** Studio's build session confirmed that `revealed_by` is `{operation, after}`, not an operation id. The third commit kept it only as text, so it would have dropped every reveal.
    - The timeline keeps a reveal that is `{operation, after}` with a case-script delay. It leaves out any other (a bare operation id, a delay with two units), and members the reveal doesn't name.
    - The view reads "revealed 2 hours after evidence.request, at the earliest" ("right after" with no delay).
    - A record listed twice (at a reveal's earliest time, and at its own arrival) shows two lines. Each line's key now includes its place in the list, so the two don't collide (a static render can't test that).
    - **Tests updated:** shared `d198-case-scripts` (the reveal kept or left out, its words, the view with a record listed twice); API `d198-studio-route` and `d198-case-scripts` (Studio's shape, kept as served).
    - **Mutation check:** 6 of 6 breaks fail a test: the reveal kept only as text (the third commit's bug), its delay not checked, its other members kept, no delay worded as "0 minutes", the reveal not worded, and "at the earliest" left out.
    - **Gates** (forge-v2-aml, private test database):
      - API: 167 files, 1,720 passed, 6 skipped.
      - Shared: 47 files, 605 passed.
      - SME app: 28 files, 198 passed.
      - Console: 78 files, 391 passed.
      - `pnpm -r typecheck`: clean.

## Main-line benchmark integration decisions

## New RL Gym, part 2: project export and re-export (22 Nov 2026)

Design: `docs/design/FORGE-RLGYM-V2-DESIGN.md` part 2. Contract read from the new RL Gym's build
(`rlgym/projects/service.py` `receive_export`, `rlgym/catalog/templates.py` `forge_qualification`, the stub
`golden_kyc.project_export`) and Studio's PR #14 (`rlgym_content.py`, `praxis_wire.py`), read only.

- **(owner, 22 Nov)** The old RL Gym is decommissioned: its outbound path is removed, not flagged off. Export runs only
  when the PM (or an Admin) presses it. Settings are `RLGYM_API_URL`, `RLGYM_WORKSPACE`, `RLGYM_FORGE_CLIENT_KEY`
  (AUTHORING-LOCAL-SETUP 4.3); any blank = not connected.
- **(from the RL Gym build)** The export's `template` {id, version, spec_sha256} must match the Studio release the RL
  Gym activated. Studio's proposal to ADI Forge does not carry them; the RL Gym's qualification record to ADI Forge
  does (`receipt.rlgym_template_id`, `rlgym_template_version`, `spec_sha256`). **(chosen by Claude)** So the export
  takes them from the template version's standing QUALIFIED qualification, and a version the RL Gym has not qualified
  cannot be exported ("RL Gym hasn't qualified this template version yet").
- **(chosen by Claude, per the snapshot)** Export opens with **one approved task** (the approved tasks so far), replacing
  the MVP1 rule "every task approved" (15 Nov) and the older end-date rule. Re-export sends the current approved
  revision of every task; unchanged ones are recognised by hash. D18 revalidation still runs first and sends failing
  tasks to Rework with nothing sent.
- **(chosen by Claude)** Three steps, because the RL Gym fetches packages from ADI Forge during the call: (1) checks and
  package storage in a committed transaction, (2) the call (outside any transaction), (3) the run and audit
  (`project.exported_to_rlgym`) in a short transaction. New `runCommandPrepared` gives staff commands the existing
  prepare-outside-the-transaction pattern; a repeated Idempotency-Key replays without calling the RL Gym.
- **(chosen by Claude)** `export_id` = `exp-` + 16 hex of the JCS hash of everything the body carries, so one export ID
  never stands for two bodies (the RL Gym refuses that) and a retry after a failure resends the same export.
  `export_sha256` = JCS SHA-256 of the body without it (strings and integers only, so it equals the RL Gym's hash).
  `Idempotency-Key` = `export_sha256`. `package_ref` = `forge://packages/<sha>` (RL Gym to accept it).
- **(chosen by Claude)** `case_selector` = the slot's case value under the snake-cased form field it fills
  (`S1.applicationType` → `application_type`), the slot's coverage tags, and `edge_cases` from the slot's edge case
  (`[]` when none). ADI Forge has no `completeness` today, so it is not sent. **Open for the RL Gym team:** whether it
  needs `completeness`. A task without a case is not sent (`CASE_SELECTOR_MISSING`).
- **(chosen by Claude)** `corrects_revision` = revision - 1 for revision > 1. `sme_batch_id` waits for part 3.
  `project_config.mode` from the template's agent mode.
- **(chosen by Claude)** New append-only table `RlGymProjectExport` (body without package content, tasks sent, not sent,
  outcome `received | rejected | unavailable`, HTTP status, RL Gym request ID, receipt or error). A refused or
  unanswered export is kept too. "In RL Gym" = the task's current record was in a received export and not blocked.
- **(chosen by Claude)** Removed: the ZIP/NDJSON project export, `POST /projects/:id/validate`, the task-page Validate
  card and the Tasks-table multi-select Validate (PR #102), `anvil/export-client.ts`, `anvil/validator.ts` and their
  tests. Kept: the template routes the RL Gym and Studio call, the offline export job, and earlier
  `ProjectValidationRun` rows (append-only history). The QA smoke job now only reads the export state.

## New RL Gym, part 3: Benchmark review (22 Nov 2026)

Design: `docs/design/FORGE-RLGYM-V2-DESIGN.md` part 3. Contract read from the new RL Gym's build (`rlgym/results/sme.py`
`create_batch` / `receive_decisions`, `rlgym/results/routes.py`, `rlgym/integrations.py` dispatcher), read only.

- **(owner, 22 Nov)** The project's Reviewers and its PM decide; "task needs correction" is a normal Rework.
- **(from the RL Gym build)** The batch arrives as `POST /api/v1/projects/{id}/run-reviews` with the RL Gym's ANVIL key,
  an `Idempotency-Key` (its outbox row) and an extra `batch_sha256` field; it reads `forge_batch_ref` from the top level
  of the reply (no `{data}` envelope). Decisions go to `POST /sme-review-batches/{batch_id}/decisions` (Idempotency-Key
  required), each needing `item_id`, `decision`, non-empty `rationale`, `decided_by`, and `criterion_id` for
  `grader_wrong` / `rubric_correction`. A different decision on a decided item is refused; the same one is accepted.
- **(chosen by Claude)** Who: Admins, the owning PM, and console Reviewers assigned to the project (`ProjectReviewer`).
  Candidate-app (SME) reviewers have no Benchmark review screen yet.
- **(chosen by Claude)** Three append-only tables: `RlGymReviewBatch` (body as received, unique per client and
  `batch_id`; the same batch again returns the same `forge_batch_ref`, other content is 409), `RlGymReviewDecision`
  (one per item, enforced by a unique index; rationale and, for grader/rubric, criterion required by CHECK), and
  `RlGymDecisionDelivery` (every send attempt with outcome, HTTP status, RL Gym request ID or error).
- **(chosen by Claude)** Deciding and sending are two calls: the decision is recorded (and a task correction applied)
  in one transaction; then "Send to RL Gym" calls the RL Gym outside any transaction and records the attempt. The
  console does both on Decide; "Send again" retries with the same `Idempotency-Key` (`forge-decision-<id>`). Not an
  outbox worker: a failed send stays visible on the item until someone sends it again.
- **(chosen by Claude)** `decided_by` = `adi-forge-user:<user id>`, never a name or email.
- **(chosen by Claude)** "Task needs correction" moves an approved task to Rework (status, revision +1, rework count +1,
  slot back to in progress, a REWORK review with notes `Benchmark review: <rationale>`, audit
  `task.rework_benchmark_review`); its approved record stays. The author fixes it in the same workbench with the same
  AI assist. The next re-export carries the new revision with `corrects_revision` and `sme_batch_id` (the batch of the
  task's latest correction decision).
- **(chosen by Claude)** RL Gym's `suspected_cause` is shown labelled as a hint; it never pre-selects a decision.

## New RL Gym, part 4: SME needs to Studio (22 Nov 2026)

Design: `docs/design/FORGE-RLGYM-V2-DESIGN.md` part 4. Contract read from Studio's PR #14 (`utility/inbox/api.py`,
`utility/core/auth.py`, `scripts/send_inbox_item.py`), read only.

- **(owner, 22 Nov)** Authors can send a need to the PM (the only author-screen addition); Reviewers and the PM raise
  needs too; only the PM sends to Studio.
- **(from Studio)** `POST /api/v1/inbox-items` takes `kind`, `source` (`adi-forge`), `template_id`, `version`,
  `project_id`, `summary`, `evidence[]`, `needed_by` (and others ADI Forge does not use), refuses unknown fields, and
  answers `202 {id}`. Locally it accepts a service principal by trusted headers (`X-Tenant-Id`, `X-Actor-Id`,
  `X-Actor-Kind: service`, `X-Actor-Roles: service`) with an `Idempotency-Key`. Reading an item (`GET`) needs a Studio
  designer or admin, so ADI Forge cannot show Studio's status yet. **Open for Studio:** the production key for ADI
  Forge, and a way for ADI Forge to see item status (the proposed webhook, or `GET` for a service).
- **(chosen by Claude)** Settings `STUDIO_API_URL`, `STUDIO_INBOX_KEY` (Bearer, used when set), and for local
  `STUDIO_TENANT_ID`, `STUDIO_SERVICE_ACTOR_ID`. Connected = URL plus a key or the local principal.
- **(chosen by Claude)** The author's control is one collapsed "Send a need to PM" card on the task page beside
  "Propose a policy document" (kind and a note). The workbench, AI assist and Policy screens are unchanged (tested).
  Reviewers raise needs from a Benchmark review item ("Raise a need", with the batch and item as its source).
- **(chosen by Claude)** Three append-only tables: `SmeNeed`, `SmeNeedClosure` (REJECTED or RESOLVED, once per need, with a
  reason) and `SmeNeedSend` (each send with the body, Studio's item ID or error). State: open → sent (a received send),
  or rejected / resolved. A sent need can only be resolved, not rejected. Needs of one kind go to Studio as one item,
  with each need as evidence (`need_id`, `kind`, `task_id`, `raised_by` role, `note`; no names or emails).
  `template_id`/`version` come from the RL Gym's qualification record (the Studio Template ID), else null.
- **(chosen by Claude)** A task with an open or sent "New edge case" need is not exported
  (`WAITING_FOR_NEW_CASE_KIND`) until the PM resolves or rejects it, because Studio's status does not come back yet.
- **(chosen by Claude)** The console lists the author by role only ("Author"); their task identifies them to the PM.

## New RL Gym: project ID in the RL Gym's form (22 Nov 2026)

- **(from the RL Gym build)** The RL Gym's `projects` table accepts only `project_id ~ '^prj_[a-z0-9]{4,40}$'`
  (migration `039_rlgym_foundation.sql`), so an export naming the project by its ADI Forge UUID is refused.
- **(chosen by Claude; owner asked to fix it)** ADI Forge sends `prj_` + the UUID's 32 hex digits
  (`rlgymProjectId`) as the export's `project_id`, in the export URL, and as the `project_id` of SME needs sent to
  Studio, so all three products name the project alike. It converts back exactly (`forgeProjectId`): the RL Gym's
  `run-reviews` call may name the project either way, and anything else is not found. Stored rows keep the UUID.
