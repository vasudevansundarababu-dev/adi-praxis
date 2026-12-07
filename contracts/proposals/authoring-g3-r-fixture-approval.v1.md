# PROPOSAL — Authoring mechanical approval evidence (A-59)

The isolated local fixture harness may expose `GET /api/v1/integrations/studio/g3-r-fixture-approvals/{sha256}?project_id={projectId}` using the fixture tenant's ANVIL service grant. The response is immutable RFC 8785 JSON with the exact `X-ADI-Content-SHA256` header. Production apps do not register this route.

```json
{
  "schema_version": "adi.forge.g3-r-fixture-approval.v1",
  "project_id": "<Authoring project UUID>",
  "bundle_sha256": "<Studio bundle SHA-256>",
  "policy_library": { "revision": 1, "sha256": "<target Authoring policy revision SHA-256>" },
  "coverage_rows_sha256": "<verified coverage projection SHA-256>",
  "approvals": [
    { "scope": "coverage_approval", "approver_kind": "fixture", "role": "fixture_admin", "fixture_approver_id": "g3-r-fixture-admin" },
    { "scope": "procedure", "approver_kind": "fixture", "role": "fixture_admin", "fixture_approver_id": "g3-r-fixture-admin" },
    { "scope": "coverage_attestation", "approver_kind": "fixture", "role": "fixture_admin", "fixture_approver_id": "g3-r-fixture-admin" }
  ]
}
```

The labelled seed verifies the project’s exact review-only binding, published source-linked draft policy bytes and approved Studio coverage projection before adding a row. The fixture-approved target draft remains outside normal published-library reads. An authenticated fixture caller can pull its exact bytes at `GET /api/v1/integrations/studio/g3-r-fixture-approvals/{sha256}/policy-library?project_id={projectId}`. It never writes SME sign-offs. Admission uses fixture evidence for `dry_run` only.

A-63 extends the append-only receipt with an optional `project_values: { revision, sha256 }` pin. A receipt without that pin is intermediate evidence. Mechanical qualification requires the pin. The scoped `GET /api/v1/integrations/studio/g3-r-fixture-approvals/{sha256}/project-values?project_id={projectId}` returns canonical JSON.

```json
{
  "schema_version": "adi.forge.project-values.v1",
  "project_id": "<Authoring project UUID>",
  "bundle_sha256": "<Studio bundle SHA-256>",
  "revision": 2,
  "sha256": "<SHA-256 of canonical values>",
  "values": {
    "clause_map": { "logical-clause": "authoring-rule-id" },
    "clause_sources": { "logical-clause": { "sha256": "<source document SHA-256>", "locator": "<SOP locator>" } },
    "thresholds": {},
    "escalation_roles": {},
    "extra_bank_gates": []
  }
}
```

The response's `X-ADI-Content-SHA256` hashes the canonical `values` object in the ordinary Project Values revision. Verify the envelope's project, bundle and revision against the immutable receipt. The fixture seed validates the Studio requirements digest and the source document hash of each mapped policy rule. The ordinary Admin approval table remains empty.

For policy drafts, `stage-fixture-library` runs the normal C1 builder over exact latest draft version, content and source hashes. The builder reports unresolved fields and writes no revision when validation fails. A completed fixture draft export is isolated and retains `DRAFT` visibility. The fixture approval read is the only service path that exposes it. Authorship and policy state remain in the original draft records.

A-64 permits an optional `supplemental_policy_library: { revision, sha256 }` reference alongside the base policy pin. The scoped read uses `/supplemental-policy-library` before the same `project_id` query. Each library keeps its exact independent bytes and rule IDs. A duplicate rule ID across the two libraries fails rather than overriding a linked original. A-64 draft source audits retain the original document digest, version and locator alongside the captured policy document digest. The K1 workbook's quoted cells can be verified in the original workbook using the recorded cell addresses.

A-65 adds optional `simulation: { epoch, policy_date_source: "fixture" }` to the fixture receipt. The seed requires the exact same epoch in a fixture draft library's provenance. When a rule has no source-backed effective date, C1 may resolve its date using that explicit local simulation input. Normal rule and document records retain their real effective dates, including an unset date. The ordinary policy read still refuses an unpublished fixture export. The catalog projection is loaded via the ordinary fact-catalog API after verifying the bundle and requirements digest, and its ID is `bundle.<bundle_sha256>.<requirements_sha256>`.

A-67 permits explicit human-source gaps in a fixture receipt. `source_gaps` is an optional list of `{ clause_id, reason: "source_gap", dependency_ref }` entries. Authoring re-derives every unmapped required input from exact Studio requirements. The declared gap set must match the complete unmapped list exactly and may contain only missing clauses. Undeclared clauses, unknown role or threshold values, and duplicate entries are refused. Normal Admin approval still requires a complete mapping. Studio excludes dependent checks and cases from truth and records each gap and dependency reference in the release proof.

The loopback-only catalogue read uses `GET /api/v1/integrations/studio/g3-r-fixture-approvals/{approval_sha256}/template-proposal?project_id={projectId}`. It projects the scope's immutable Authoring release binding into the exact P-02 identity fields and adds `schema_version: "adi.forge.fixture-template-proposal.v1"`, `project_id`, `fixture_approval_sha256`, `qualification: "fixture_only"` and the explicit fixture approver identity. It requires an exact fixture approval with Project Values and the matching historical review-only event. The normal catalogue and P-02/P-03 rows are independent. The scoped response uses the JCS SHA-256 of the entire JSON body in its header.
