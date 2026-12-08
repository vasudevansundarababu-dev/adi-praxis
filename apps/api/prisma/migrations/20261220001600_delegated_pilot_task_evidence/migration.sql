CREATE TABLE "BenchmarkDelegatedTaskEvidence" (
    "id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "draft_revision" INTEGER NOT NULL CHECK ("draft_revision" > 0),
    "bundle_sha256" TEXT NOT NULL CHECK ("bundle_sha256" ~ '^[0-9a-f]{64}$'),
    "output" JSONB NOT NULL,
    "validation" JSONB NOT NULL,
    "procedure_signoff" JSONB NOT NULL,
    "coverage_signoff" JSONB NOT NULL,
    "procedure_sha256" TEXT NOT NULL CHECK ("procedure_sha256" ~ '^[0-9a-f]{64}$'),
    "coverage_sha256" TEXT NOT NULL CHECK ("coverage_sha256" ~ '^[0-9a-f]{64}$'),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BenchmarkDelegatedTaskEvidence_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BenchmarkDelegatedTaskEvidence_procedure_sha256_key" ON "BenchmarkDelegatedTaskEvidence"("procedure_sha256");
CREATE UNIQUE INDEX "BenchmarkDelegatedTaskEvidence_coverage_sha256_key" ON "BenchmarkDelegatedTaskEvidence"("coverage_sha256");
CREATE UNIQUE INDEX "BenchmarkDelegatedTaskEvidence_client_task_revision_key" ON "BenchmarkDelegatedTaskEvidence"("client_id", "task_id", "draft_revision", "bundle_sha256");
CREATE INDEX "BenchmarkDelegatedTaskEvidence_client_project_bundle_idx" ON "BenchmarkDelegatedTaskEvidence"("client_id", "project_id", "bundle_sha256");

CREATE TRIGGER "BenchmarkDelegatedTaskEvidence_append_only" BEFORE UPDATE OR DELETE ON "BenchmarkDelegatedTaskEvidence" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "BenchmarkDelegatedTaskEvidence_no_truncate" BEFORE TRUNCATE ON "BenchmarkDelegatedTaskEvidence" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
REVOKE UPDATE, DELETE, TRUNCATE ON "BenchmarkDelegatedTaskEvidence" FROM PUBLIC, CURRENT_USER;
