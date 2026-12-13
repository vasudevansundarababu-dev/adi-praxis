CREATE TABLE "v4_project_setup_revisions" (
    "project_id" UUID NOT NULL REFERENCES "Project"("id") ON DELETE RESTRICT,
    "revision" INTEGER NOT NULL CHECK ("revision" > 0),
    "template_id" UUID NOT NULL REFERENCES "studio_v4_publications"("template_id") ON DELETE RESTRICT,
    "declaration_sha256" TEXT NOT NULL,
    "entries" JSONB NOT NULL,
    "confirmed" BOOLEAN NOT NULL,
    "actor_id" UUID NOT NULL,
    "actor_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("project_id", "revision")
);

CREATE TABLE "v4_project_wording_revisions" (
    "project_id" UUID NOT NULL REFERENCES "Project"("id") ON DELETE RESTRICT,
    "screen" TEXT NOT NULL CHECK ("screen" IN ('sme_task', 'project_setup')),
    "revision" INTEGER NOT NULL CHECK ("revision" > 0),
    "wording" JSONB NOT NULL,
    "actor_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("project_id", "screen", "revision")
);

CREATE FUNCTION v4_project_history_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'V4 project setup and wording history is append-only';
END
$$;

CREATE TRIGGER v4_project_setup_immutable BEFORE UPDATE OR DELETE ON "v4_project_setup_revisions"
    FOR EACH ROW EXECUTE FUNCTION v4_project_history_immutable();
CREATE TRIGGER v4_project_setup_no_truncate BEFORE TRUNCATE ON "v4_project_setup_revisions"
    FOR EACH STATEMENT EXECUTE FUNCTION v4_project_history_immutable();
CREATE TRIGGER v4_project_wording_immutable BEFORE UPDATE OR DELETE ON "v4_project_wording_revisions"
    FOR EACH ROW EXECUTE FUNCTION v4_project_history_immutable();
CREATE TRIGGER v4_project_wording_no_truncate BEFORE TRUNCATE ON "v4_project_wording_revisions"
    FOR EACH STATEMENT EXECUTE FUNCTION v4_project_history_immutable();
