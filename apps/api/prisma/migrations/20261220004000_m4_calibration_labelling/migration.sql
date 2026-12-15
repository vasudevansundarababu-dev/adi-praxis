-- CreateTable
CREATE TABLE "CalibrationBatch" (
    "id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "set_ref" JSONB NOT NULL,
    "points" JSONB NOT NULL,
    "task_ids" TEXT[],
    "assigned_sme_user_id" UUID NOT NULL,
    "request_sha256" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CalibrationBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CalibrationItem" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "batch_id" UUID NOT NULL,
    "item_key" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "narrative" TEXT NOT NULL,
    "narrative_sha256" TEXT NOT NULL,
    "source_note" TEXT NOT NULL,

    CONSTRAINT "CalibrationItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CalibrationLabel" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "sme_user_id" UUID NOT NULL,
    "labels" JSONB NOT NULL,
    "via" TEXT NOT NULL,
    "on_behalf" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CalibrationLabel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CalibrationBatch_client_id_assigned_sme_user_id_idx" ON "CalibrationBatch"("client_id", "assigned_sme_user_id");

-- CreateIndex
CREATE INDEX "CalibrationBatch_client_id_project_id_idx" ON "CalibrationBatch"("client_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "CalibrationItem_batch_id_item_key_key" ON "CalibrationItem"("batch_id", "item_key");

-- CreateIndex
CREATE INDEX "CalibrationLabel_batch_id_idx" ON "CalibrationLabel"("batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "CalibrationLabel_item_id_sme_user_id_key" ON "CalibrationLabel"("item_id", "sme_user_id");

-- AddForeignKey
ALTER TABLE "CalibrationItem" ADD CONSTRAINT "CalibrationItem_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "CalibrationBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CalibrationLabel" ADD CONSTRAINT "CalibrationLabel_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "CalibrationBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CalibrationLabel" ADD CONSTRAINT "CalibrationLabel_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "CalibrationItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Batches, items and labels are never changed or deleted (praxis_append_only, M6).
CREATE TRIGGER calibration_batch_append_only BEFORE UPDATE OR DELETE ON "CalibrationBatch" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER calibration_item_append_only BEFORE UPDATE OR DELETE ON "CalibrationItem" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER calibration_label_append_only BEFORE UPDATE OR DELETE ON "CalibrationLabel" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
