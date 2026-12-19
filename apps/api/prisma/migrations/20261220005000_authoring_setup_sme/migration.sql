-- 20 Dec 2026: policy library import with requirements, the new Project Setup, Setup proposals and SME tool requests.
ALTER TYPE "PolicyDocumentOrigin" ADD VALUE IF NOT EXISTS 'LIBRARY_IMPORT';

CREATE TABLE "policy_library_imports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "library_id" TEXT NOT NULL,
    "schema_version" TEXT NOT NULL,
    "file_sha256" TEXT NOT NULL,
    "fact_catalog" TEXT,
    "rules" INTEGER NOT NULL,
    "versions" INTEGER NOT NULL,
    "requirements" INTEGER NOT NULL,
    "documents" INTEGER NOT NULL,
    "report" JSONB NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "policy_library_imports_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "policy_library_imports_client_id_project_id_idx" ON "policy_library_imports"("client_id", "project_id");

CREATE TABLE "v4_project_setup_briefs" (
    "project_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "template_id" UUID NOT NULL,
    "content" JSONB NOT NULL,
    "confirmed" BOOLEAN NOT NULL,
    "actor_id" UUID NOT NULL,
    "actor_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "v4_project_setup_briefs_pkey" PRIMARY KEY ("project_id", "revision")
);

CREATE TABLE "v4_setup_proposals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "model" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "notes" TEXT,
    "judgements" JSONB,
    "requested_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "judged_at" TIMESTAMP(3),
    CONSTRAINT "v4_setup_proposals_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "v4_setup_proposals_project_id_created_at_idx" ON "v4_setup_proposals"("project_id", "created_at");

CREATE TABLE "tool_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_instance_id" UUID NOT NULL,
    "sme_user_id" UUID NOT NULL,
    "sme_name" TEXT,
    "need" TEXT NOT NULL,
    "environment" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decided_by_id" UUID,
    "decided_name" TEXT,
    "decided_at" TIMESTAMP(3),
    "decline_reason" TEXT,
    "push" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tool_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tool_requests_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'DECLINED'))
);
CREATE INDEX "tool_requests_project_id_status_idx" ON "tool_requests"("project_id", "status");
CREATE INDEX "tool_requests_task_instance_id_idx" ON "tool_requests"("task_instance_id");

-- Append-only: an import record and a setup revision never change; a tool request's words never change.
CREATE FUNCTION authoring_setup_sme_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: % on % is not allowed', TG_OP, TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER policy_library_imports_append_only BEFORE UPDATE OR DELETE ON "policy_library_imports" FOR EACH ROW EXECUTE FUNCTION authoring_setup_sme_append_only();
CREATE TRIGGER v4_project_setup_briefs_append_only BEFORE UPDATE OR DELETE ON "v4_project_setup_briefs" FOR EACH ROW EXECUTE FUNCTION authoring_setup_sme_append_only();
CREATE FUNCTION tool_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: DELETE on tool_requests' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.need IS DISTINCT FROM OLD.need OR NEW.task_instance_id IS DISTINCT FROM OLD.task_instance_id OR NEW.sme_user_id IS DISTINCT FROM OLD.sme_user_id THEN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: a tool request''s words never change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'PENDING' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: a decided tool request stays decided' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tool_requests_guard BEFORE UPDATE OR DELETE ON "tool_requests" FOR EACH ROW EXECUTE FUNCTION tool_requests_guard();
