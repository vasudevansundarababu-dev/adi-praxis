CREATE TABLE "BenchmarkV3Export" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "client_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "gym_project_id" TEXT NOT NULL,
  "workspace" TEXT NOT NULL,
  "sha256" TEXT NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  "body" JSONB NOT NULL,
  "requested_by_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BenchmarkV3Export_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BenchmarkV3Export_client_id_sha256_key" ON "BenchmarkV3Export" ("client_id", "sha256");
CREATE INDEX "BenchmarkV3Export_project_id_created_at_idx" ON "BenchmarkV3Export" ("project_id", "created_at");

CREATE TABLE "BenchmarkV3ExportReceipt" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "client_id" UUID NOT NULL,
  "export_id" UUID NOT NULL REFERENCES "BenchmarkV3Export"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "receipt_id" TEXT NOT NULL,
  "sha256" TEXT NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  "state" TEXT NOT NULL CHECK ("state" IN ('imported', 'superseding', 'unchanged', 'blocked')),
  "body" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BenchmarkV3ExportReceipt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BenchmarkV3ExportReceipt_client_id_receipt_id_key" ON "BenchmarkV3ExportReceipt" ("client_id", "receipt_id");
CREATE INDEX "BenchmarkV3ExportReceipt_export_id_created_at_idx" ON "BenchmarkV3ExportReceipt" ("export_id", "created_at");

CREATE TRIGGER "BenchmarkV3Export_append_only" BEFORE UPDATE OR DELETE ON "BenchmarkV3Export" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "BenchmarkV3Export_no_truncate" BEFORE TRUNCATE ON "BenchmarkV3Export" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
CREATE TRIGGER "BenchmarkV3ExportReceipt_append_only" BEFORE UPDATE OR DELETE ON "BenchmarkV3ExportReceipt" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "BenchmarkV3ExportReceipt_no_truncate" BEFORE TRUNCATE ON "BenchmarkV3ExportReceipt" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
