CREATE TABLE "BenchmarkV3FixtureApproval" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "client_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "bundle_sha256" TEXT NOT NULL CHECK ("bundle_sha256" ~ '^[0-9a-f]{64}$'),
  "sha256" TEXT NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  "body" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BenchmarkV3FixtureApproval_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BenchmarkV3FixtureApproval_sha256_key" ON "BenchmarkV3FixtureApproval" ("sha256");
CREATE INDEX "BenchmarkV3FixtureApproval_client_id_project_id_idx" ON "BenchmarkV3FixtureApproval" ("client_id", "project_id");
CREATE TRIGGER "BenchmarkV3FixtureApproval_append_only" BEFORE UPDATE OR DELETE ON "BenchmarkV3FixtureApproval" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "BenchmarkV3FixtureApproval_no_truncate" BEFORE TRUNCATE ON "BenchmarkV3FixtureApproval" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
REVOKE UPDATE, DELETE, TRUNCATE ON "BenchmarkV3FixtureApproval" FROM PUBLIC, CURRENT_USER;
