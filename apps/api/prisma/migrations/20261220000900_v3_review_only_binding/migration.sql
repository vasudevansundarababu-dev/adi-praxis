CREATE TABLE "ProjectStudioBindingEvent" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "sequence" BIGSERIAL NOT NULL,
  "client_id" UUID NOT NULL,
  "project_id" UUID NOT NULL REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "template_id" UUID NOT NULL,
  "bundle_sha256" TEXT NOT NULL CHECK ("bundle_sha256" ~ '^[0-9a-f]{64}$'),
  "state" TEXT NOT NULL CHECK ("state" IN ('review_only', 'qualified')),
  "sme_user_ids" UUID[] NOT NULL,
  "reason" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectStudioBindingEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectStudioBindingEvent_sequence_key" ON "ProjectStudioBindingEvent" ("sequence");
CREATE INDEX "ProjectStudioBindingEvent_project_id_sequence_idx" ON "ProjectStudioBindingEvent" ("project_id", "sequence");
CREATE INDEX "ProjectStudioBindingEvent_client_id_bundle_sha256_idx" ON "ProjectStudioBindingEvent" ("client_id", "bundle_sha256");
CREATE TRIGGER "ProjectStudioBindingEvent_append_only" BEFORE UPDATE OR DELETE ON "ProjectStudioBindingEvent"
  FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ProjectStudioBindingEvent_no_truncate" BEFORE TRUNCATE ON "ProjectStudioBindingEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
