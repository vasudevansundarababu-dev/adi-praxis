CREATE TABLE "studio_v4_fit_statuses" (
    "template_id" UUID NOT NULL REFERENCES "studio_v4_releases" ("template_id"),
    "seq" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "fitted" JSONB NOT NULL,
    "later_covered" JSONB NOT NULL,
    PRIMARY KEY ("template_id", "seq")
);

CREATE TABLE "studio_v4_publication_deliveries" (
    "id" UUID PRIMARY KEY,
    "template_id" UUID NOT NULL REFERENCES "studio_v4_publications" ("template_id"),
    "message" TEXT NOT NULL,
    "attempted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX ON "studio_v4_publication_deliveries" ("template_id", "attempted_at");

CREATE TRIGGER studio_v4_fit_statuses_immutable BEFORE UPDATE OR DELETE ON "studio_v4_fit_statuses"
    FOR EACH ROW EXECUTE FUNCTION studio_v4_reject_mutation();
CREATE TRIGGER studio_v4_fit_statuses_no_truncate BEFORE TRUNCATE ON "studio_v4_fit_statuses"
    FOR EACH STATEMENT EXECUTE FUNCTION studio_v4_reject_mutation();

CREATE TRIGGER studio_v4_publication_deliveries_immutable BEFORE UPDATE OR DELETE ON "studio_v4_publication_deliveries"
    FOR EACH ROW EXECUTE FUNCTION studio_v4_reject_mutation();
CREATE TRIGGER studio_v4_publication_deliveries_no_truncate BEFORE TRUNCATE ON "studio_v4_publication_deliveries"
    FOR EACH STATEMENT EXECUTE FUNCTION studio_v4_reject_mutation();
