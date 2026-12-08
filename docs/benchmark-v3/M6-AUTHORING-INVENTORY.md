# M6 Authoring test inventory reconciliation

The historical base and A-71 snapshot count Vitest IDs from `apps/api`, `apps/web`, `apps/candidate` and `packages/shared`. The checked-in snapshot generator joins the unescaped test names with newlines. A literal newline inside the unchanged `packages/shared/test/candidate.test.ts` case creates one extra physical line. Its parameterized name ends in `/ok\nSet-Cookie: x -> /home` when escaped.

| Inventory | Physical lines | Distinct Vitest IDs |
|---|---:|---:|
| Historical base in `SNAPSHOT-BASE/tests.txt` | 2,944 | 2,943 |
| A-71 snapshot on `40e7b552` and replayed on reviewed M5 head `ed60c98d` | 2,978 | 2,977 |

The exact difference contains 61 additions and 27 removals. The archived A-71 snapshot and a fresh replay of the M5-parent four-workspace collection compare byte for byte. The recorded hashes and unambiguous JSON method/file and name sets are in `comms/M6-EVIDENCE/AUTHORING/CF-4-exact-vitest-set-diff.json`. The repository-wide test run also executes `packages/mcp-replay`; runtime pass and conditional skip totals are separate from this inventory.

A-84 added the Playwright ID `e2e/policy-tabs.spec.ts › REQ-B3 an earlier Review deep link cannot undo a later Export tab selection`. This takes the browser inventory from 62 to 63. It has no effect on the Vitest snapshot. M6 adds four new `REQ-O4` Vitest cases for visible wording, active route isolation, exact archive bytes and access refusals. One existing public-help case changed names to trace the new requirement.
