CREATE TABLE "BenchmarkCoverageDraft" (
  "task_id" UUID PRIMARY KEY REFERENCES "TaskInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "content" JSONB NOT NULL
);

CREATE TABLE "BenchmarkCoverageApproval" (
  "record_id" UUID PRIMARY KEY REFERENCES "ApprovedTaskRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "content" JSONB NOT NULL,
  "sha256" TEXT NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$')
);

-- The approved task chain and its coverage handoff are immutable.
CREATE TRIGGER benchmark_coverage_approval_immutable
BEFORE UPDATE OR DELETE ON "BenchmarkCoverageApproval"
FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
