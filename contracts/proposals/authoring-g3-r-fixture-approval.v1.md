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
