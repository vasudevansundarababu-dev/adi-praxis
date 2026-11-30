-- E-021 / E-022 (owner approved both, 30 Nov 2026): template-driven projects for AML. Additive only: new tables and
-- nullable columns; no existing row changes. Every new table is append-only, like the policy library revisions.

-- SOPs in the policy library: libraryKind "sop" with the SOP's id (TRIAGE-01, ESC-03…), unique per project.
ALTER TABLE "PolicyDocument" ADD COLUMN "sop_id" TEXT;
ALTER TABLE "PolicyDocument" DROP CONSTRAINT "PolicyDocument_library_kind_check";
ALTER TABLE "PolicyDocument" ADD CONSTRAINT "PolicyDocument_library_kind_check" CHECK ("library_kind" IS NULL OR "library_kind" IN ('official_text', 'bank_policy', 'sop'));
ALTER TABLE "PolicyDocument" ADD CONSTRAINT "PolicyDocument_sop_id_check" CHECK (("sop_id" IS NULL) OR ("library_kind" = 'sop' AND "sop_id" ~ '^[A-Z][A-Z0-9-]{0,39}$'));
CREATE UNIQUE INDEX "PolicyDocument_project_id_sop_id_key" ON "PolicyDocument"("project_id", "sop_id") WHERE "sop_id" IS NOT NULL;

-- The workspace each RL Gym export went to.
ALTER TABLE "RlGymProjectExport" ADD COLUMN "workspace" TEXT;

CREATE TABLE "ProjectProfile" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "profile_key" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "body" JSONB NOT NULL,
    "body_sha256" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectProfile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProjectProfile_key_check" CHECK ("profile_key" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND "version" >= 1)
);
CREATE UNIQUE INDEX "ProjectProfile_project_id_profile_key_version_key" ON "ProjectProfile"("project_id", "profile_key", "version");
CREATE INDEX "ProjectProfile_client_id_project_id_idx" ON "ProjectProfile"("client_id", "project_id");

CREATE TABLE "ProjectSectionContent" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "section_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" JSONB NOT NULL,
    "content_sha256" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectSectionContent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProjectSectionContent_version_check" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX "ProjectSectionContent_project_id_section_key_version_key" ON "ProjectSectionContent"("project_id", "section_key", "version");
CREATE INDEX "ProjectSectionContent_client_id_project_id_idx" ON "ProjectSectionContent"("client_id", "project_id");

CREATE TABLE "ProjectContentApproval" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "content_type" TEXT NOT NULL,
    "content_id" UUID NOT NULL,
    "approved_by_id" UUID NOT NULL,
    "approved_role" TEXT NOT NULL,
    "note" TEXT,
    "approved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectContentApproval_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProjectContentApproval_type_check" CHECK ("content_type" IN ('profile', 'section', 'sop'))
);
CREATE UNIQUE INDEX "ProjectContentApproval_content_type_content_id_key" ON "ProjectContentApproval"("content_type", "content_id");
CREATE INDEX "ProjectContentApproval_client_id_project_id_idx" ON "ProjectContentApproval"("client_id", "project_id");

CREATE TABLE "ProjectExportTarget" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "workspace" TEXT NOT NULL,
    "set_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectExportTarget_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProjectExportTarget_workspace_check" CHECK ("workspace" ~ '^[a-z0-9][a-z0-9-]{0,62}$')
);
CREATE INDEX "ProjectExportTarget_project_id_created_at_idx" ON "ProjectExportTarget"("project_id", "created_at");

CREATE TABLE "StudioDatasetVersion" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "alias" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "envelope" JSONB NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StudioDatasetVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StudioDatasetVersion_client_id_alias_version_key" ON "StudioDatasetVersion"("client_id", "alias", "version");

CREATE TABLE "EdgeCaseRequest" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_instance_id" UUID,
    "request_id" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "body_sha256" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "http_status" INTEGER,
    "receipt" JSONB,
    "error" JSONB,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EdgeCaseRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EdgeCaseRequest_outcome_check" CHECK ("outcome" IN ('sent', 'failed', 'not_configured'))
);
CREATE UNIQUE INDEX "EdgeCaseRequest_request_id_key" ON "EdgeCaseRequest"("request_id");
CREATE INDEX "EdgeCaseRequest_project_id_created_at_idx" ON "EdgeCaseRequest"("project_id", "created_at");

-- E-022 content issued at approval (contracts-e022 §0): the task, task_cases and rubric envelopes of each approved record
-- of a template-driven project, stored once so the content API serves them by version and by hash without recomputing.
CREATE TABLE "ContentEnvelope" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "content_type" TEXT NOT NULL,
    "content_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "envelope" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContentEnvelope_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ContentEnvelope_type_check" CHECK ("content_type" IN ('task', 'task_cases', 'rubric') AND "version" >= 1 AND "sha256" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "ContentEnvelope_client_id_content_type_content_id_version_key" ON "ContentEnvelope"("client_id", "content_type", "content_id", "version");
CREATE INDEX "ContentEnvelope_client_id_sha256_idx" ON "ContentEnvelope"("client_id", "sha256");
CREATE INDEX "ContentEnvelope_record_id_idx" ON "ContentEnvelope"("record_id");

-- Append-only, enforced in the database (the same functions as the library revisions and the approved records).
CREATE TRIGGER "ContentEnvelope_append_only" BEFORE UPDATE OR DELETE ON "ContentEnvelope" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ContentEnvelope_no_truncate" BEFORE TRUNCATE ON "ContentEnvelope" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
CREATE TRIGGER "ProjectProfile_append_only" BEFORE UPDATE OR DELETE ON "ProjectProfile" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ProjectProfile_no_truncate" BEFORE TRUNCATE ON "ProjectProfile" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
CREATE TRIGGER "ProjectSectionContent_append_only" BEFORE UPDATE OR DELETE ON "ProjectSectionContent" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ProjectSectionContent_no_truncate" BEFORE TRUNCATE ON "ProjectSectionContent" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
CREATE TRIGGER "ProjectContentApproval_append_only" BEFORE UPDATE OR DELETE ON "ProjectContentApproval" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ProjectContentApproval_no_truncate" BEFORE TRUNCATE ON "ProjectContentApproval" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
CREATE TRIGGER "ProjectExportTarget_append_only" BEFORE UPDATE OR DELETE ON "ProjectExportTarget" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ProjectExportTarget_no_truncate" BEFORE TRUNCATE ON "ProjectExportTarget" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
CREATE TRIGGER "StudioDatasetVersion_append_only" BEFORE UPDATE OR DELETE ON "StudioDatasetVersion" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "StudioDatasetVersion_no_truncate" BEFORE TRUNCATE ON "StudioDatasetVersion" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
CREATE TRIGGER "EdgeCaseRequest_append_only" BEFORE UPDATE OR DELETE ON "EdgeCaseRequest" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "EdgeCaseRequest_no_truncate" BEFORE TRUNCATE ON "EdgeCaseRequest" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
REVOKE UPDATE, DELETE ON "ProjectProfile", "ProjectSectionContent", "ProjectContentApproval", "ProjectExportTarget", "StudioDatasetVersion", "EdgeCaseRequest", "ContentEnvelope" FROM PUBLIC;
REVOKE UPDATE, DELETE ON "ProjectProfile", "ProjectSectionContent", "ProjectContentApproval", "ProjectExportTarget", "StudioDatasetVersion", "EdgeCaseRequest", "ContentEnvelope" FROM CURRENT_USER;

-- D-153: the publisher's role at publish time, so a library revision's approval (content API) never changes later.
ALTER TABLE "PolicyLibraryExport" ADD COLUMN "published_role" TEXT;
