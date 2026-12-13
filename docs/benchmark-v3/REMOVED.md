# Authoring Benchmark v3 removals

## A-39 and M5-T10

| Removed surface | Replacement or archive |
| --- | --- |
| Console `/review/rl` and `/review/rl/:id`, with the sidebar and home entry | The project Benchmark tab shows the read-only historic queue and verdicts. Archive API lives at `GET /projects/:id/benchmark-reviews/archived` and `GET /projects/:id/benchmark-reviews/archived/:taskId`. Historical source artifacts remain tenant- and project-scoped. |
| Legacy `GET /review/rl`, `GET /review/rl/:id`, `POST /review/rl/:id/claim` and `POST /review/rl/:id/verdict` | Archived review records and legacy service ingress/result pulls remain available. No new console verdict can be written on the archived queue. |
| Harbor Tasks DB & JSON at `/templates/tasks`, header shortcut, and all `/studio-tasks` routes | Removed page, task store browser/client mock and API registration. Stored Harbor tasks and bundles are retained. |
| Harbor grading result on task review and `GET /review/tasks/:id/judge` | The old stored judge rows remain in the archive. v3 task screens show Studio procedure validation and computed truth. |
| Console `/templates/forms` and `/templates/:id/generate` | Template selection is read-only and comes from the Studio release catalogue. Historical compiler jobs and their internal contracts remain. |
| Console `/projects/:id/tasks/:taskId/policy` | Task review shows frozen policy revision/digest. Project policy and the approved task snapshot API remain available. |
| v3 legacy rubric editing/coverage diagnostics, rubric snippets, tag claim/approval and local compiler export | v3 approval uses immutable Studio procedure submissions and approved coverage. Legacy v1/v2 handlers continue to serve the earlier workflow. |

Verification commands in the Authoring repository:

```
rg -n '/review/rl|/studio-tasks|/templates/tasks|/templates/forms' apps/api/src apps/web/app apps/web/components apps/web/lib
rg --files 'apps/web/app/(console)' | rg '/(templates/\[id\]/generate|projects/\[id\]/tasks/\[taskId\]/policy)/page.tsx$'
```

The commands return no matches. Tests retain removed route names only to assert 404. The upstream build plan is outside the writable worktree, so the A-39 OPEN-6 resolution is recorded here and in the milestone report.

## I5 V4 project navigation

- V4 projects route the old Policies entry points to Project Setup and omit the
  Policies tab. The legacy setup paths and separate library publish command
  refuse V4 projects. The corresponding paths still serve the earlier project
  types.
- Verify the version guards with
  `rg -n 'studioV4|legacyProject|Confirm the library from Project Setup' 'apps/web/app/(console)/projects' apps/web/components/forge/project-{page,shell}.tsx apps/api/src/routes/{project-setup,policy-library}.ts`.
