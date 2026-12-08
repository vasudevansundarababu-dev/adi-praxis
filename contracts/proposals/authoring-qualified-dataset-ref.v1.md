# PROPOSAL — A-71 ordinary Studio dataset binding

Studio exposes `GET /api/v1/releases/{release_sha256}/dataset-ref` to the Authoring service credential only after an ordinary release has finalized. The public dataset reference identifies one already published, immutable actor-side manifest. The response does not contain case truth, case manifest rows, effective binding or alias resolution. `canonical_digest` is the lowercase SHA-256 of RFC 8785 JSON over the other four root fields.

```json
{
  "release_sha256": "<Studio release SHA-256>",
  "bundle_sha256": "<exact P-02 bundle SHA-256>",
  "template_revision": {
    "revision_id": "<immutable Studio revision UUID>",
    "template_key": "aml-uc1",
    "spec_sha256": "<exact P-02 template SHA-256>"
  },
  "dataset": { "alias": "aml-uc1", "version": 8, "sha256": "<Studio actor dataset body SHA-256>" },
  "canonical_digest": "<reference SHA-256>"
}
```

Studio calls Authoring after ordinary P-03 and release finalization. The existing scoped ANVIL service credential and an idempotency key are required.

```http
POST /api/v1/integrations/anvil/templates/qualifications/dataset-bindings
```

```json
{
  "project_id": "<Authoring project UUID>",
  "template_version_id": "<Authoring P-02 template version UUID>",
  "release_sha256": "<Studio release SHA-256>",
  "bundle_sha256": "<exact P-02 bundle SHA-256>"
}
```

Authoring verifies the current tenant project and P-03-qualified P-02 template before reading Studio, verifies the release/bundle/template backlinks and exact digest, and checks the delivered actor manifest's alias, version and body hash. It checks the project scope again under a lock before appending the binding. Exact repeats return the original response for the same idempotency key or HTTP 200 for an equivalent subsequent request. A changed binding for the same project/template is refused. The response adds `binding_id`, `project_id` and `template_version_id` to the five fields in the Studio projection.

Task approval freezes the submitted v3 coverage only against this qualified record. A missing binding or mismatched digest fails the approval transaction. The old injected task selector is never used. A-59 fixture catalogue approvals and the Gym's dry-run registry path do not create an ordinary project dataset binding.
