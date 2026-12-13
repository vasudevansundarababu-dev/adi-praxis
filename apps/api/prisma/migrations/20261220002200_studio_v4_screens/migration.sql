CREATE TABLE "studio_v4_screen_revisions" (
    "template_id" UUID NOT NULL REFERENCES "studio_v4_publications"("template_id"),
    "screen" TEXT NOT NULL CHECK ("screen" IN ('sme_task', 'project_setup')),
    "version" INTEGER NOT NULL CHECK ("version" > 0),
    "content" JSONB NOT NULL,
    PRIMARY KEY ("template_id", "screen", "version")
);

CREATE TABLE "studio_v4_screen_drafts" (
    "template_id" UUID NOT NULL REFERENCES "studio_v4_publications"("template_id"),
    "screen" TEXT NOT NULL CHECK ("screen" IN ('sme_task', 'project_setup')),
    "revision" INTEGER NOT NULL CHECK ("revision" > 0),
    "base_version" INTEGER NOT NULL CHECK ("base_version" > 0),
    "definition" JSONB NOT NULL,
    PRIMARY KEY ("template_id", "screen", "revision"),
    FOREIGN KEY ("template_id", "screen", "base_version")
      REFERENCES "studio_v4_screen_revisions"("template_id", "screen", "version")
);

CREATE FUNCTION studio_v4_screen_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Studio V4 screen history is append-only';
END
$$;

CREATE TRIGGER studio_v4_screen_revision_immutable BEFORE UPDATE OR DELETE ON "studio_v4_screen_revisions"
    FOR EACH ROW EXECUTE FUNCTION studio_v4_screen_immutable();
CREATE TRIGGER studio_v4_screen_revision_no_truncate BEFORE TRUNCATE ON "studio_v4_screen_revisions"
    FOR EACH STATEMENT EXECUTE FUNCTION studio_v4_screen_immutable();
CREATE TRIGGER studio_v4_screen_draft_immutable BEFORE UPDATE OR DELETE ON "studio_v4_screen_drafts"
    FOR EACH ROW EXECUTE FUNCTION studio_v4_screen_immutable();
CREATE TRIGGER studio_v4_screen_draft_no_truncate BEFORE TRUNCATE ON "studio_v4_screen_drafts"
    FOR EACH STATEMENT EXECUTE FUNCTION studio_v4_screen_immutable();
