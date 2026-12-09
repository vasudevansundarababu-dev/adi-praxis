# PROPOSAL — v3 run review decision exchange

A-44 retains the existing RL Gym review request and result routes and leaves the legacy wire unchanged. The v3 request notification would carry project ID, run ID, review batch ID, and one or more Authoring task and verdict SHA-256 references. Authoring would fetch the authenticated verdict.v1 by digest. The request never carries the verdict body, a score update or a result override.

An assigned SME submits a judgment using the existing task decision surface. Each decision is separate from its verdict and is stored under the exact run, task and verdict SHA-256. The existing verdict and score are never written. A different verdict digest requires a new review item.

The proposed v3 result reader would select an exact `run_id` and `verdict_sha256`, with an optional stable `after` sequence and a bounded page limit. The result contains only the ordered decision ID and cursor, run and task IDs, verdict digest, judgment, rationale, and timestamp. It does not expose score fields or reissue a score pass. A late-arriving decision receives a greater cursor independent of wall-clock ties. Scope is the verified service principal's tenant and project.

Until the external wire is approved, exercise this behavior behind the local integration client using vendored verdict.v1. Do not enable a production v3 notification or result cursor through this proposal alone.
