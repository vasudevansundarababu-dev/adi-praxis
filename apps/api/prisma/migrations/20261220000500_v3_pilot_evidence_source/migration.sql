ALTER TABLE "BenchmarkPilotEvidence" ADD COLUMN "source_evidence_id" TEXT;

DROP INDEX "BenchmarkPilotEvidence_project_id_sha256_key";
CREATE UNIQUE INDEX "BenchmarkPilotEvidence_project_id_sha256_source_evidence_id_key"
  ON "BenchmarkPilotEvidence" ("project_id", "sha256", "source_evidence_id");
