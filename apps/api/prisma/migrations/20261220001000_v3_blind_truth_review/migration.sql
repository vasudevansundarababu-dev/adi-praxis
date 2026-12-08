ALTER TABLE "Project" ADD COLUMN "truth_spot_agreement" JSONB;
ALTER TABLE "OutcomeBatch"
  ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'legacy' CHECK ("mode" IN ('legacy', 'blind_truth')),
  ADD COLUMN "bundle_sha256" TEXT,
  ADD COLUMN "environment_sha256" TEXT,
  ADD COLUMN "matched_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "compared_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "OutcomeBatch" DROP CONSTRAINT "OutcomeBatch_state_check";
ALTER TABLE "OutcomeBatch" ADD CONSTRAINT "OutcomeBatch_state_check" CHECK (
  ("mode" = 'legacy' AND "state" IN ('open', 'awaiting_check', 'sent', 'send_failed'))
  OR ("mode" = 'blind_truth' AND "state" IN ('open', 'pending_truth', 'submitted'))
);
ALTER TABLE "OutcomeBatchItem"
  ADD COLUMN "blind_evidence_refs" TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN "blind_truth_ref" JSONB,
  ADD COLUMN "blind_comparison" JSONB;

CREATE TABLE "ComputedTruthDispute" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "client_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "batch_item_id" UUID NOT NULL,
  "case_id" TEXT NOT NULL,
  "label" TEXT NOT NULL DEFAULT 'computed truth',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ComputedTruthDispute_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ComputedTruthDispute_batch_item_id_key" ON "ComputedTruthDispute" ("batch_item_id");
CREATE INDEX "ComputedTruthDispute_client_id_project_id_idx" ON "ComputedTruthDispute" ("client_id", "project_id");
CREATE TRIGGER "ComputedTruthDispute_append_only" BEFORE UPDATE OR DELETE ON "ComputedTruthDispute"
  FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ComputedTruthDispute_no_truncate" BEFORE TRUNCATE ON "ComputedTruthDispute"
  FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
