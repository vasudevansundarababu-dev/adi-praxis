# A-116 Authoring implementation assumptions

The topic starts from exact Authoring software checkpoint head `b30aae509a1ea74b90fd9225a2f03c64759f818f`. A-116 grants only its named pilot writes. A-117 releases test-first implementation. Ordinary workflow states, identities, hash and role validation remain authoritative.

| Boundary | Existing source | Test-first work |
|---|---|---|
| Internal account, role and route access | `apps/api/src/auth/actor.ts:4`, `auth/sessions.ts:34`–`:53`, `auth/rbac.ts:79`–`:141`, `routes/users.ts:46`, `:113` | Deny a dedicated account on unlisted endpoints even with Admin. Classify trusted session identity; request headers, JSON and account display name alone never grant permission. Missing local-only gate, malformed or expired grant, failed owner validation, wrong actor or tenant must fail closed. Preserve the exact existing guards for normal people, candidate identities and service accounts. |
| Runtime grant scope | `apps/api/src/config.ts:6`–`:12`, `apps/api/src/app.ts:392` | Trusted server-owned A-116 declaration pins actor UUID, tenant, delegator UUID and allowed exact project/family targets. Check active same-tenant owner/Admin and verified actor identity. Require local app mode and loopback; default feature disabled. Verify target from persisted project/release inside execution. Grant expires at the end of the named UTC date. |
| Values approval | `apps/api/src/routes/project-values.ts:75`–`:97`, `benchmark-v3/project-values.ts:81`, `prisma/schema.prisma:3693` | Add only exact designated-route access for verified actor and exact persisted target. Preserve latest revision, unmapped and canonical values hash checks, and revalidate active exact qualified same-bundle target. Store actual delegated actor and append provenance atomically; reuse immutable receipts only by their original attribution. |
| Append-only assurance | `apps/api/src/platform/command.ts:165`–`:228`, `platform/audit.ts:4`–`:34`, `prisma/schema.prisma:1252`, `jobs/grant-app-role.ts:4` | Link actual internal actor, owner, grant and reason to exact action, persisted subject and hash. Do not change already-issued hashes; have authoritative readback explicitly carry a separately attributed provenance record before downstream acceptance. Do not rely on a display-name-only convention. |
| Ordinary project/load order | `apps/api/src/routes/projects.ts:146`–`:158`, `:261`–`:279`, `benchmark-v3/project-review-binding.ts:21`–`:56` | Keep qualified-release prerequisite for ordinary project creation. The existing pending review binding requires an active real same-tenant SME and creates assigned tasks. A-108 ruled out review_only on actual pilot. Do not create an orphan Task or fake candidate to avoid the release cycle. |
| Draft, validated submission, decision and sign-off | `apps/api/src/routes/work.ts:141`, `:375`, `:493`, `routes/task-review.ts:140`, `routes/sme-signoffs.ts:17`, `:45`–`:110`, `benchmark-v3/approved-task.ts:26`–`:54`, `prisma/schema.prisma:858`–`:895` | Human draft and sign-off remain unchanged. Delegated drafts need the A-104-style strict writable fields and source identifiers, with no simulated consent. A delegated sign-off must not populate a human signer field or independent-review KPI. Its exact pending-subject path, delegated immutable receipt identity and authoritative cross-product verification need the release-cycle decision. |
| Export and consumers | `apps/api/src/benchmark-v3/project-export.ts:18`–`:102`, `routes/benchmark.ts:507`, `:572`, `:614`; Studio `api/utility/releases/coordinator.py:343`–`:360`, `v3_gates.py:118`–`:137` | Current Studio release gate verifies a strict human sign-off before release. Do not mislabel delegation as SME to satisfy it. Authoring export validates real project, values, accepted records, both sign-off scopes and coverage. Preserve all of those checks and authoritative independent-SME-pending readback. |

Prove the guard before any changes to protected workflows. Prove each newly enabled operation separately and leave unimplemented scope closed. Negative tests cover inactive/lower role owner, mismatched actor or tenant, wrong target IDs/bundle, expiry/revocation, missing feature, unlisted routes, client assertion spoof, and concurrent/idempotent mutation. Positive Values cases test label in approval/status reads and immutable repeat behavior; failures include stale revision, blocking values gaps and hash mismatch. Cross-product receipt tests are acceptance before enabling pre-release signing or ordinary export for delegated automation.

## A-119 authorized review-to-release route

A-119 replaces the early A-105/A-108 project-order assumption. The authorized
pre-release source is an A-50 `review_only` project, scoped to the exact Studio
bundle and real SME assignment. The delegate records evidence as itself. A
different ordinary project follows the qualified release and may carry an
immutable reference to that source. The source remains review-only and cannot
be exported. Export readiness requires an exact verified qualified Studio
release proof, including both scoped sign-offs, approved coverage, Values,
published policy and dataset. An independently issued SME signature is still
pending until recorded by the human workflow.

## A-120 scoped provisioning and A-119 export

The grant is trusted local application configuration. Its operation array
lists the exact method and path per permitted action. The known eight families
can each reserve one review project and one distinct ordinary project for the
same compiled bundle. The reservation binds review creation to exact existing
SME IDs. The ordinary route still requires current qualification for the exact
bundle.

The review project grant pins the authored task and its citations together,
the normalized Values import plus its source hashes, and the exact same-tenant
published source-policy project, revision, and export hash. The delegate
re-envelopes the policy for the review project and keeps the original source
content intact. Review-only sources are non-runnable and cannot export.
An ordinary project attaches the exact immutable review output by reference
and can stage a separate RL Gym pull artifact once the existing active status
and scoped workspace gates pass. Staging does not create an import receipt.

A-122 adds a benchmark-specific activation command for the qualified ordinary
project. It rechecks the attached release, both sign-offs, the approved Values
revision and the exact published policy on the ordinary target. It accepts a
clean DRAFT, writes ACTIVE plus delegated audit provenance, and leaves SME
staffing and compensation fields empty. The ordinary project retains the
reference to the review-only task, without authoring a second task or copying
the approval. Normal staffing submit keeps its existing behavior. RL Gym
export requires the benchmark ACTIVE status and rechecks target policy and
reference integrity.

## A-137 source-bound first policy publication

The pilot publication command accepts the digest of the manifest in the
trusted target grant. It loads the same-bundle requirements and currently
registered native document versions on the review-only project. Each rule
pins source file and normalized text digests, its source clause, and the
verbatim quote at a specific character offset. The native rule, citation,
review and library checks still apply. The exact required clause map must
resolve to the immutable base rules or the approved additions.

A first publication starts with an empty review-target rule set. A supplement
uses the same-tenant non-test published base pin, its unchanged rules and
compatible fact catalog. It appends a new immutable target revision and audits
the native rule approval and the delegated source pins. The published source
revision and the standard human routes remain unchanged. The existing
A-120 source-link continues to copy only published bytes and now rejects a
test-only source for delegated ordinary use.

This command reads existing native document versions. Actual use requires
the active delegated identity and a valid source intake for each document on
the selected project, including separate normalized text proof. Local packet
files do not establish that intake or project approval.

### Exact A-137 native source intake

`apps/api/src/routes/pilot-policy-source-intakes.ts` registers `POST /api/v1/projects/{projectId}/policy/pilot-source-intakes` for the exact A-116 intake grant on an allowlisted non-test review-only project. Its strict JSON body has `intake_sha256` and the canonical Base64 file. The allowed descriptor resides in server-side grant metadata, specifies a permitted source class and immutable native metadata, and pins the true original and normalized text digests. The operation uses the original native reader, scanner and document/version storage. It returns a native version ID only after storage readback and separate attributable audit. The file cap is the same 10 MiB as native policy intake. Generic upload and source-link contracts are unchanged. The A-137 publisher independently repeats its own source verification before issuance.

The eight owner source inventories and native SHA readbacks are held in the handover. The route itself is tested on disposable data. Actual owner policy intake still requires the A-150 bootstrap, same-bundle ordinary Studio outputs, verified native catalog and object-store configuration. XLSX is pending supported, source-accountable normalization. A-141 public-source defaults are a separate approval and receipt path.

### A-154 to A-156 native policy fact binding

The existing `PUT /api/v1/projects/{projectId}/policy/fact-catalog` permits the exact review-only A-116 scoped actor to bind only the catalog reconstructed from the typed Studio projection. The scoped Studio GET returns canonical bytes and `X-ADI-Content-SHA256` for `/api/v1/compiled-bundles/{bundle_sha256}/policy-fact-catalog`. Authoring checks the response header, canonical bytes and digest, bundle, exact family pack, declared field types and deterministic double-underscore aliases. It rejects invalid types, aliases, path/alias collisions, and nonmatching caller catalog bodies. The ordinary human PUT stays unchanged.

The first policy publication now requires an append-only binding receipt for the exact latest native catalog and compiled projection. UC1 can bind a new catalog from the issued projection with exact archived empty-catalog lineage. The native publisher verifies immutable source project, catalog ID/version/SHA, zero archived facts, and unconditional source rule versions before carrying the original rules forward under the new catalog. The original r4 bytes stay immutable. K1 requires a same-bundle legacy compatibility receipt. The archived catalog's aliases have no embedded source paths, and the current Studio projection has no approved legacy mapping. The K1 scoped route refuses and lists the exact missing aliases. A generic approved pack or coincidentally similar base name cannot satisfy the gate.

### A-141 scoped public-default provenance

The bounded public-default path covers only the documented AML UC3 US bank SAR filing-clock gap. Its server-pinned descriptor carries the exact official GovInfo capture URL, section, capture date, original and normalized SHA-256 and the label `industry practice default, pending SME confirmation`. Native intake records the document as `official_text` and verifies readback. The exact publication rule points to an evidenced gap, covers only an explicit positive boolean in the same-bundle typed fact catalog, and carries the same label on the rule and approval provenance. The immutable publication receipt exposes the source citation and digest. Owner-sourced clauses and archived libraries keep precedence. Other proposed public defaults remain in the handover evidence without a runtime authority claim.

### A-157 exact K1 workbook intake

`POST /api/v1/projects/{projectId}/policy/pilot-workbook-intakes` accepts only the A-157 original workbook and only its exact A-116 allowlisted K1 review project and bundle. The established spreadsheet reader verifies the four approved cells before the native text reader verifies the complete derivative hash. The original remains privately stored against the derivative document version. The same-project original-to-derived receipt includes all approved locators, source and derivative digests, scoped grant, and exact issuer readback. The A-137 publisher verifies this receipt and the original workbook again, then places the two exact primary and corroborating cell citations on each supported Teen rule. Generic XLSX intake, legacy K1 catalog matching and independent SME review keep their guards.

The K1 public signature/date fallback is limited to the applicable agreement and available retained signature record, with official E-SIGN authority and the exact industry-practice label. A missing signature or timestamp remains unresolved. The rule does not substitute public general provisions for a product's effective date or a specific case decision.

### A161 UC2 public-authority fallback and A162 actor facts

`apps/api/src/policy/pilot-publication-manifest.ts` admits the exact GovInfo
bank SAR source and FinCEN's separate narrative guidance under the existing
`public_a141` label. Both original and native text digests are fixed.
`apps/api/src/auth/delegated-pilot.ts` limits those captures to the existing
UC2 review-only target. The native intake route and its standard size, tenant,
content and document-version checks are unchanged.

`apps/api/src/policy/pilot-source-publication.ts` binds the exact first
`PIL-FR-01` fallback and both native intake receipts to the same tenant,
project and bundle. The authoritative scope must come from the same-bundle
Studio catalog's direct visible jurisdiction and institution-kind facts.
A derived decision or outcome cannot satisfy scope. The source-labelled rule
applies to internal filing review and keeps the independent decision, routing,
custody and actual filing distinct. For the public fallback only, its verified
qualifying document also travels in the standard library's existing document
list. The rule's primary source remains the CFR.

`apps/api/test/uc2-public-policy-source.test.ts` checks strict source pins,
family scope and the required separate guidance reference. The presently
reviewed UC2 actor catalog does not supply the two eligible scalar scope fields.
Native operational publication remains held until the successor projection,
owner bootstrap and ordinary approval inputs verify.

For the UC2 fallback, the actor's primary C1 source text is the bounded
§ 1020.320(a)(1)–(2) passage from the already verified native CFR document.
The scoped publisher verifies its exact text digest before passing it through
the existing C1 field. This avoids clipping off the governing provision when
the same PDF page starts with the previous section. Other policy exports retain
their ordinary passage selection.

### A164 project scope and A165 release readback

The A-120 native Values import accepts optional strict `values.pilot_scope`
with the A-164 label and values `pilot values`, `bank` and `US` only for an
exact allowlisted review-only project. UC2's public rule applies inside that
project scope. Its manifest pins the latest imported Values revision and
digest, and publication checks the normal same-bundle imported receipt and
A-116 actor/owner provenance. The formal approval and Studio-facing approved
readback require the same revision used for publication. Actor-visible case
facts do not provide regulatory scope.

The release runner reads its existing own-user, selected project, catalog,
Values and exact published policy routes. Each read is an explicit A-116
method/path with the current delegate's same-tenant and exact-bundle scope.
The selected review project's existing draft read additionally exposes cold
task IDs/revisions and stamped, verified current sign-off digests. It exposes
no private authored or grader payload.

### A165 cold policy-source receipt selection

An A137 manifest may carry an explicit native `document_version_id` as
before, or select its native intake through the exact `source_intake_sha256`
that is bound by the original grant. K1 can also select its exact verified
workbook receipt without providing a new UUID. The receiver looks up the
single immutable same-tenant, review-project, bundle, actor and owner receipt
under the existing locked publication transaction. Both primary and
qualifying source document identities are recorded after resolution. Native
raw/normalized digest, approved span, applicable source class and policy
revision checks still run. No source version is inferred from a title or
document match.

The runner can independently read the authorized receipt at
`GET /api/v1/projects/:projectId/policy/pilot-source-intakes/:sha256`. It
returns the verified receipt ID, bundle and raw/normalized digest, without
document bytes. The K1 GET selector is the exact approved original workbook
SHA. Its bytes and normalized derivative must still match their native
records. The draft GET exposes stable review project/bundle pins next to the
cold task ID, so re-reading can verify the same ID after its revision advances.
