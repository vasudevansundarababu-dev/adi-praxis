# Shared contracts copied from Studio: release and publish (I3)

The shared form of release and publish. Kept in Studio's repository (`contracts/schemas/shared/`,
`contracts/fixtures/shared/`) and copied here unchanged; do not edit a file here.

| Contract | File | Document `schema_version` | Written in | Read by |
|---|---|---|---|---|
| Release handoff | `schemas/shared/release-handoff.v1.schema.json` | `adi.utility.release-handoff.v1` | Studio | Authoring |
| Publish receipt | `schemas/shared/publish-receipt.v1.schema.json` | `adi.utility.publish-receipt.v1` | Authoring | Studio |

- `fixtures/shared/<contract>/valid/` must be accepted. `fixtures/shared/<contract>/invalid/` must be refused, and
  `invalid/expected.json` says why: by the schema (pointer and keyword), or by a named rule the schema cannot state.
- `SHA256SUMS` holds, for each file here, the same line as Studio's `contracts/shared-SHA256SUMS`. `SOURCE.json`
  names the Studio commit copied from and the fingerprints of both lists.
- The digest of a handoff is the lower-case hex SHA-256 of the RFC 8785 canonical JSON of the whole handoff without
  its `digest` member.

The fingerprint list proves these files are the same as Studio's. It does not prove that Authoring applies the same
rules: `apps/api/test/studio-shared-release-contract.test.ts` runs every sample through Authoring's own validator
and canonical JSON. The rules are stated in plain words in Studio's `contracts/schemas/shared/README.md`.
