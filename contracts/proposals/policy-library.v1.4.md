# Proposal: `adi.utility.policy-library.v1.4` (20 Dec 2026)

Status: proposed by Authoring; the RL Gym already reads this shape (branch `automation/rlgym-zen-grading`,
`zen_grading/library.py`, `FORMAT_WITH_CHECKS`). Not a fork: Authoring writes exactly what the RL Gym reads.

## Why not "v1.2 plus `requirement`"

- `v1.2` (SOPs) and `v1.3` (regulations and tables) are already taken in Authoring's library export.
- `requirement` is already a field of every version in v1.1: the version's text. A structured requirement under the same
  name would change the meaning of an existing field.

So the requirement check gets its own name, `requirement_check`, in the next free version, v1.4.

## The change

v1.4 = v1.3 plus one optional member on each rule version:

```json
"requirement_check": {
  "kind": "case | record | action",
  "met": { "<clause-condition.v1 predicate>": "..." },
  "when": { "<clause-condition.v1 predicate, optional>": "..." },
  "judged": "<optional: the part a predicate cannot settle; it goes to the LLM judge>",
  "critical": true
}
```

- `kind`: where the facts are read. `case` from the case data; `record` from the agent's step record; `action` from
  the agent's actions in the trace.
- `met`: when the rule is met. Every fact it names is in the library's fact catalog.
- `when`: optional; narrows when the rule applies, beyond the version's `condition` (the rule applies when both hold).
- `judged`: optional words; the deterministic part still grades.
- `critical`: optional, `true` only (owner, 20 Dec 2026: critical failures come from library rules). Failing this
  requirement is a critical failure. Absent means not critical; Authoring drops a `false` on import.

A version without `requirement_check` is not graded. Everything else is as in v1.3.

## What Authoring does

- **Import** (Admin): reads v1, v1.1, v1.2 or v1.3 with the companion requirements file (keyed `rule_id@version`), or
  v1.4 with `requirement_check` inside each version. Every imported version is a draft; an approval in the file is
  kept as history only. The import is checked whole and refused with every problem; nothing is written.
- **Approve** (Admin, on the library screen): the same checks as a review.
- **Export**: writes `requirement_check` on each approved version that has one, and labels the file v1.4 only then.
  A library with no requirement checks keeps its old format and its exact bytes.

## Not decided here

- A value the fact catalog does not list (for example `tin_kind = itin` when the catalog lists only `ssn`) is
  accepted at import as a warning, because the RL Gym reads predicates as written. Authoring's export still checks a
  version's `condition` against the catalog, as it always has, so such a rule cannot be published until the catalog
  lists the value or the Admin excludes the rule.
