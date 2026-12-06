BEGIN;

-- Coverage belongs to exactly the same client as its enclosing task or approval.
ALTER TABLE "BenchmarkCoverageDraft" ADD COLUMN "client_id" UUID;
ALTER TABLE "BenchmarkCoverageApproval" ADD COLUMN "client_id" UUID;

UPDATE "BenchmarkCoverageDraft" AS coverage
SET "client_id" = task."client_id"
FROM "TaskInstance" AS task
WHERE task."id" = coverage."task_id";

-- ADD COLUMN holds an exclusive lock until commit. Only the tenant column is
-- backfilled, and the original immutability trigger is restored in this transaction.
ALTER TABLE "BenchmarkCoverageApproval" DISABLE TRIGGER benchmark_coverage_approval_immutable;

UPDATE "BenchmarkCoverageApproval" AS coverage
SET "client_id" = record."client_id"
FROM "ApprovedTaskRecord" AS record
WHERE record."id" = coverage."record_id";

ALTER TABLE "BenchmarkCoverageApproval" ENABLE TRIGGER benchmark_coverage_approval_immutable;

CREATE UNIQUE INDEX "TaskInstance_id_client_id_key" ON "TaskInstance" ("id", "client_id");
CREATE UNIQUE INDEX "ApprovedTaskRecord_id_client_id_key" ON "ApprovedTaskRecord" ("id", "client_id");
CREATE UNIQUE INDEX "BenchmarkCoverageDraft_task_id_client_id_key" ON "BenchmarkCoverageDraft" ("task_id", "client_id");
CREATE UNIQUE INDEX "BenchmarkCoverageApproval_record_id_client_id_key" ON "BenchmarkCoverageApproval" ("record_id", "client_id");

ALTER TABLE "BenchmarkCoverageDraft"
  ALTER COLUMN "client_id" SET NOT NULL,
  DROP CONSTRAINT "BenchmarkCoverageDraft_task_id_fkey",
  ADD CONSTRAINT "BenchmarkCoverageDraft_task_id_client_id_fkey"
    FOREIGN KEY ("task_id", "client_id") REFERENCES "TaskInstance" ("id", "client_id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BenchmarkCoverageApproval"
  ALTER COLUMN "client_id" SET NOT NULL,
  DROP CONSTRAINT "BenchmarkCoverageApproval_record_id_fkey",
  ADD CONSTRAINT "BenchmarkCoverageApproval_record_id_client_id_fkey"
    FOREIGN KEY ("record_id", "client_id") REFERENCES "ApprovedTaskRecord" ("id", "client_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
