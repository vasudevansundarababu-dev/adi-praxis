-- D-192: when the SME applied the kept items into their saved draft, for the owner's timing comparison (additive).
ALTER TABLE "TaskDocumentDraft" ADD COLUMN "applied_at" TIMESTAMP(3);
