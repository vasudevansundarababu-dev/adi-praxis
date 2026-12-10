REVOKE UPDATE, DELETE, TRUNCATE ON
  "BenchmarkPilotEvidence", "StudioTemplateRelease", "ProjectValuesRevision", "ProjectValuesApproval",
  "BenchmarkSmeSignoff", "ProjectStudioBindingEvent", "ComputedTruthDispute",
  "BenchmarkV3Export", "BenchmarkV3ExportReceipt"
FROM PUBLIC, CURRENT_USER;

-- Foreign key checks lock the referenced row as its table owner. The owner
-- needs UPDATE on a key column. Append-only triggers still forbid mutations.
GRANT UPDATE ("template_id") ON "StudioTemplateRelease" TO CURRENT_USER;
GRANT UPDATE ("id") ON "ProjectValuesRevision", "BenchmarkV3Export" TO CURRENT_USER;
