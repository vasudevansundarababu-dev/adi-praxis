CREATE TABLE "StudioTemplateRelease" (
  "template_id" UUID NOT NULL REFERENCES "Template"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "client_id" UUID NOT NULL,
  "studio_template_version_id" UUID NOT NULL,
  "template_key" TEXT NOT NULL,
  "template_version" TEXT NOT NULL,
  "template_sha256" TEXT NOT NULL CHECK ("template_sha256" ~ '^[0-9a-f]{64}$'),
  "bundle_sha256" TEXT NOT NULL CHECK ("bundle_sha256" ~ '^[0-9a-f]{64}$'),
  "metric_protocol_sha256" TEXT NOT NULL CHECK ("metric_protocol_sha256" ~ '^[0-9a-f]{64}$'),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StudioTemplateRelease_pkey" PRIMARY KEY ("template_id")
);

CREATE UNIQUE INDEX "StudioTemplateRelease_client_id_studio_template_version_id_key"
  ON "StudioTemplateRelease" ("client_id", "studio_template_version_id");
CREATE UNIQUE INDEX "StudioTemplateRelease_client_id_template_key_template_version_key"
  ON "StudioTemplateRelease" ("client_id", "template_key", "template_version");

CREATE TRIGGER "StudioTemplateRelease_append_only" BEFORE UPDATE OR DELETE ON "StudioTemplateRelease"
  FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "StudioTemplateRelease_no_truncate" BEFORE TRUNCATE ON "StudioTemplateRelease"
  FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
