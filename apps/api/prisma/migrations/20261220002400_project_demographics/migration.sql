CREATE TABLE "project_demographics_revisions" (
    "project_id" UUID NOT NULL REFERENCES "Project"("id") ON DELETE RESTRICT,
    "revision" INTEGER NOT NULL CHECK ("revision" > 0),
    "criteria" JSONB NOT NULL,
    "actor_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("project_id", "revision")
);

CREATE FUNCTION project_demographics_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Project demographics history is append-only';
END
$$;

CREATE TRIGGER project_demographics_no_edits BEFORE UPDATE OR DELETE ON "project_demographics_revisions"
    FOR EACH ROW EXECUTE FUNCTION project_demographics_immutable();
CREATE TRIGGER project_demographics_no_truncate BEFORE TRUNCATE ON "project_demographics_revisions"
    FOR EACH STATEMENT EXECUTE FUNCTION project_demographics_immutable();
