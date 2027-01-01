ALTER TABLE "CalibrationLabel"
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" > 0);
DROP INDEX "CalibrationLabel_item_id_sme_user_id_key";
CREATE UNIQUE INDEX "CalibrationLabel_item_id_sme_user_id_revision_key"
  ON "CalibrationLabel" ("item_id", "sme_user_id", "revision");

CREATE TABLE "CalibrationBatchApproval" (
  "batch_id" UUID PRIMARY KEY REFERENCES "CalibrationBatch" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE FUNCTION public.calibration_batch_approval_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND public.in_cancelled_project_delete() THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'append-only table "%": % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END;
$$;
CREATE TRIGGER calibration_batch_approval_append_only
  BEFORE UPDATE OR DELETE ON "CalibrationBatchApproval"
  FOR EACH ROW EXECUTE FUNCTION public.calibration_batch_approval_guard();
