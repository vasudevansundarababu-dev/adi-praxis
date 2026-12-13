CREATE TABLE "studio_v4_releases" (
    "template_id" UUID PRIMARY KEY REFERENCES "Template"("id"),
    "client_id" UUID NOT NULL,
    "studio_tenant" TEXT NOT NULL,
    "release_id" TEXT NOT NULL,
    "template_key" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "handoff" JSONB NOT NULL
);
CREATE UNIQUE INDEX "studio_v4_releases_client_id_studio_tenant_release_id_key"
    ON "studio_v4_releases" ("client_id", "studio_tenant", "release_id");
CREATE UNIQUE INDEX "studio_v4_releases_version_key"
    ON "studio_v4_releases" ("client_id", "studio_tenant", "template_key", "version");

CREATE TABLE "studio_v4_publications" (
    "template_id" UUID PRIMARY KEY REFERENCES "studio_v4_releases"("template_id"),
    "receipt" JSONB NOT NULL
);

CREATE FUNCTION studio_v4_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Studio V4 handoffs and publications are append-only';
END
$$;
CREATE TRIGGER studio_v4_release_immutable BEFORE UPDATE OR DELETE ON "studio_v4_releases"
    FOR EACH ROW EXECUTE FUNCTION studio_v4_reject_mutation();
CREATE TRIGGER studio_v4_publication_immutable BEFORE UPDATE OR DELETE ON "studio_v4_publications"
    FOR EACH ROW EXECUTE FUNCTION studio_v4_reject_mutation();
CREATE TRIGGER studio_v4_release_no_truncate BEFORE TRUNCATE ON "studio_v4_releases"
    FOR EACH STATEMENT EXECUTE FUNCTION studio_v4_reject_mutation();
CREATE TRIGGER studio_v4_publication_no_truncate BEFORE TRUNCATE ON "studio_v4_publications"
    FOR EACH STATEMENT EXECUTE FUNCTION studio_v4_reject_mutation();
