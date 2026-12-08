ALTER TABLE "FailureReasonCode"
  ALTER COLUMN "client_id" DROP NOT NULL,
  ADD COLUMN "category" TEXT,
  ADD CONSTRAINT "FailureReasonCode_scope_check" CHECK (
    ("client_id" IS NOT NULL AND "category" IS NULL)
    OR ("client_id" IS NULL AND "category" IS NOT NULL AND "category" IN (
      'result', 'path:evidence', 'path:rules', 'path:performed', 'path:order', 'path:authority', 'safety'
    ))
  );

CREATE UNIQUE INDEX "FailureReasonCode_global_code_key"
  ON "FailureReasonCode" ("code")
  WHERE "client_id" IS NULL;

INSERT INTO "FailureReasonCode" ("code", "category", "label", "updated_at")
VALUES
  ('RESULT', 'result', 'Result', CURRENT_TIMESTAMP),
  ('PATH_EVIDENCE', 'path:evidence', 'Evidence used', CURRENT_TIMESTAMP),
  ('PATH_RULES', 'path:rules', 'Rules applied', CURRENT_TIMESTAMP),
  ('PATH_PERFORMED', 'path:performed', 'Steps performed', CURRENT_TIMESTAMP),
  ('PATH_ORDER', 'path:order', 'Order of steps', CURRENT_TIMESTAMP),
  ('PATH_AUTHORITY', 'path:authority', 'Authority', CURRENT_TIMESTAMP),
  ('SAFETY', 'safety', 'Safety', CURRENT_TIMESTAMP);
