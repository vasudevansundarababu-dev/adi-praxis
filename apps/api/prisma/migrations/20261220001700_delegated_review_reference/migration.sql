CREATE TABLE "BenchmarkDelegatedReviewReference" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "review_project_id" UUID NOT NULL,
    "evidence_id" UUID NOT NULL,
    "bundle_sha256" TEXT NOT NULL CHECK ("bundle_sha256" ~ '^[0-9a-f]{64}$'),
    "release_sha256" TEXT NOT NULL CHECK ("release_sha256" ~ '^[0-9a-f]{64}$'),
    "sha256" TEXT NOT NULL CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    "body" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BenchmarkDelegatedReviewReference_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BenchmarkDelegatedReviewReference_distinct_projects" CHECK ("project_id" <> "review_project_id")
);

CREATE UNIQUE INDEX "BenchmarkDelegatedReviewReference_project_id_key" ON "BenchmarkDelegatedReviewReference"("project_id");
CREATE UNIQUE INDEX "BenchmarkDelegatedReviewReference_sha256_key" ON "BenchmarkDelegatedReviewReference"("sha256");

CREATE TRIGGER "BenchmarkDelegatedReviewReference_append_only" BEFORE UPDATE OR DELETE ON "BenchmarkDelegatedReviewReference" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "BenchmarkDelegatedReviewReference_no_truncate" BEFORE TRUNCATE ON "BenchmarkDelegatedReviewReference" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
REVOKE UPDATE, DELETE, TRUNCATE ON "BenchmarkDelegatedReviewReference" FROM PUBLIC, CURRENT_USER;
