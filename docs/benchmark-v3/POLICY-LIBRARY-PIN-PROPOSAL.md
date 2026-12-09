# PROPOSAL — Authoring policy library pin for Studio qualification

A-52 assigns the source to the policy library already published in Authoring. Both reads use Authoring's existing service credential for Studio, scoped to the credential's tenant and the requested project. Reads never create, publish or update a policy revision.

- `GET /api/v1/integrations/studio/policy-library?project_id={id}` returns `{library_version, sha256, clause_ids}` for the latest immutable published export. The clause IDs are the unique published `rules[].rule_id` values in those exact bytes, sorted for deterministic comparison.
- `GET /api/v1/integrations/studio/policy-library/{sha256}?project_id={id}` returns that project's matching published export as its stored canonical JSON bytes, with `X-ADI-Content-SHA256` and `Cache-Control: no-store`. A later publication does not change the bytes returned under the older pin.
- Both reads return 404 if the project or publication is missing or outside the caller's tenant. A stored hash mismatch fails closed. The client verifies the content digest before qualification and reports missing clause mappings as conformance gaps.

The values import and approval draft is a separate resource. This proposal neither treats draft project values as published policy nor creates a policy package when no approved export exists.
