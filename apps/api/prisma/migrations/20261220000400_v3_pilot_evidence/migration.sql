CREATE TABLE "BenchmarkPilotEvidence" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "sequence" BIGSERIAL NOT NULL,
  "client_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "sha256" TEXT NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  "evidence" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BenchmarkPilotEvidence_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BenchmarkPilotEvidence_sequence_key"
  ON "BenchmarkPilotEvidence" ("sequence");
CREATE UNIQUE INDEX "BenchmarkPilotEvidence_project_id_sha256_key"
  ON "BenchmarkPilotEvidence" ("project_id", "sha256");
CREATE INDEX "BenchmarkPilotEvidence_client_id_project_id_sequence_idx"
  ON "BenchmarkPilotEvidence" ("client_id", "project_id", "sequence");

CREATE TRIGGER "BenchmarkPilotEvidence_append_only" BEFORE UPDATE OR DELETE ON "BenchmarkPilotEvidence"
  FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "BenchmarkPilotEvidence_no_truncate" BEFORE TRUNCATE ON "BenchmarkPilotEvidence"
  FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
