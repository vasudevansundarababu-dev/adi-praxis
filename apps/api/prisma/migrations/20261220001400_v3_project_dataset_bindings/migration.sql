CREATE TABLE "ProjectStudioDatasetBinding" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "client_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "template_id" UUID NOT NULL,
  "release_sha256" TEXT NOT NULL CHECK ("release_sha256" ~ '^[0-9a-f]{64}$'),
  "bundle_sha256" TEXT NOT NULL CHECK ("bundle_sha256" ~ '^[0-9a-f]{64}$'),
  "template_revision_id" UUID NOT NULL,
  "template_key" TEXT NOT NULL,
  "template_spec_sha256" TEXT NOT NULL CHECK ("template_spec_sha256" ~ '^[0-9a-f]{64}$'),
  "dataset_alias" TEXT NOT NULL,
  "dataset_version" INTEGER NOT NULL CHECK ("dataset_version" > 0),
  "dataset_sha256" TEXT NOT NULL CHECK ("dataset_sha256" ~ '^[0-9a-f]{64}$'),
  "canonical_digest" TEXT NOT NULL CHECK ("canonical_digest" ~ '^[0-9a-f]{64}$'),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectStudioDatasetBinding_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectStudioDatasetBinding_project_id_template_id_key" ON "ProjectStudioDatasetBinding" ("project_id", "template_id");
CREATE TRIGGER "ProjectStudioDatasetBinding_append_only" BEFORE UPDATE OR DELETE ON "ProjectStudioDatasetBinding" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ProjectStudioDatasetBinding_no_truncate" BEFORE TRUNCATE ON "ProjectStudioDatasetBinding" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
REVOKE UPDATE, DELETE, TRUNCATE ON "ProjectStudioDatasetBinding" FROM PUBLIC, CURRENT_USER;
