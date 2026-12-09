CREATE TABLE "ProjectValuesRevision" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "client_id" UUID NOT NULL,
  "project_id" UUID NOT NULL REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "template_id" UUID NOT NULL REFERENCES "StudioTemplateRelease"("template_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL CHECK ("revision" > 0),
  "sha256" TEXT NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  "requirements_sha256" TEXT NOT NULL CHECK ("requirements_sha256" ~ '^[0-9a-f]{64}$'),
  "values" JSONB NOT NULL,
  "unmapped" TEXT[] NOT NULL,
  "sources" JSONB NOT NULL,
  "proposer_id" UUID NOT NULL,
  "proposed_by" TEXT NOT NULL CHECK ("proposed_by" IN ('skill', 'admin')),
  "task_run_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectValuesRevision_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectValuesRevision_project_id_revision_key"
  ON "ProjectValuesRevision" ("project_id", "revision");

CREATE TABLE "ProjectValuesApproval" (
  "revision_id" UUID NOT NULL REFERENCES "ProjectValuesRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "client_id" UUID NOT NULL,
  "approved_by_id" UUID NOT NULL,
  "approved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectValuesApproval_pkey" PRIMARY KEY ("revision_id")
);

CREATE TRIGGER "ProjectValuesRevision_append_only" BEFORE UPDATE OR DELETE ON "ProjectValuesRevision"
  FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ProjectValuesRevision_no_truncate" BEFORE TRUNCATE ON "ProjectValuesRevision"
  FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
CREATE TRIGGER "ProjectValuesApproval_append_only" BEFORE UPDATE OR DELETE ON "ProjectValuesApproval"
  FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ProjectValuesApproval_no_truncate" BEFORE TRUNCATE ON "ProjectValuesApproval"
  FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
