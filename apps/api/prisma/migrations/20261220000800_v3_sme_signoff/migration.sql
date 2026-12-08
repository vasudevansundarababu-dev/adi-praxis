CREATE TABLE "BenchmarkSmeSignoff" (
  "id" UUID NOT NULL,
  "client_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "task_id" UUID NOT NULL,
  "submission_id" UUID NOT NULL,
  "signer_sme_user_id" UUID NOT NULL,
  "bundle_sha256" TEXT NOT NULL CHECK ("bundle_sha256" ~ '^[0-9a-f]{64}$'),
  "subject_sha256" TEXT NOT NULL CHECK ("subject_sha256" ~ '^[0-9a-f]{64}$'),
  "scope" TEXT NOT NULL CHECK ("scope" IN ('procedure', 'coverage_attestation')),
  "sha256" TEXT NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  "signed_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BenchmarkSmeSignoff_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BenchmarkSmeSignoff_sha256_key" ON "BenchmarkSmeSignoff" ("sha256");
CREATE UNIQUE INDEX "BenchmarkSmeSignoff_submission_id_signer_sme_user_id_scope_key"
  ON "BenchmarkSmeSignoff" ("submission_id", "signer_sme_user_id", "scope");
CREATE INDEX "BenchmarkSmeSignoff_client_id_bundle_sha256_scope_project_id_idx"
  ON "BenchmarkSmeSignoff" ("client_id", "bundle_sha256", "scope", "project_id");

CREATE TRIGGER "BenchmarkSmeSignoff_append_only" BEFORE UPDATE OR DELETE ON "BenchmarkSmeSignoff"
  FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "BenchmarkSmeSignoff_no_truncate" BEFORE TRUNCATE ON "BenchmarkSmeSignoff"
  FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
