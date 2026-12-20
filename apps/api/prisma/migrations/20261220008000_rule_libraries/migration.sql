-- 20 Dec 2026 (owner): a client's rule libraries, under Admin, each a first-class record. A library's rules, versions,
-- documents, imports, fact catalogs and published revisions are stored where they always were, under the library's
-- scope id (the "project_id" column of those tables, which has no foreign key to projects). A new library's scope is
-- its own id. A library moved out of a project keeps that project's id as its scope, so its rows stay exactly as they
-- are: nothing is copied and no rule row changes. Records are added, never changed or deleted.
CREATE TABLE "rule_libraries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "scope_id" UUID NOT NULL,
    "moved_from_project_id" UUID,
    "moved_from_project_name" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rule_libraries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "rule_libraries_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
    CONSTRAINT "rule_libraries_moved_check" CHECK (("moved_from_project_id" IS NULL) = ("moved_from_project_name" IS NULL)),
    CONSTRAINT "rule_libraries_scope_check" CHECK ("moved_from_project_id" IS NULL AND "scope_id" = "id" OR "scope_id" = "moved_from_project_id")
);
CREATE UNIQUE INDEX "rule_libraries_scope_id_key" ON "rule_libraries"("scope_id");
CREATE UNIQUE INDEX "rule_libraries_client_id_name_key" ON "rule_libraries"("client_id", lower(btrim("name")));
CREATE INDEX "rule_libraries_client_id_idx" ON "rule_libraries"("client_id");

CREATE FUNCTION rule_libraries_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: % on rule_libraries', TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;
CREATE TRIGGER rule_libraries_guard BEFORE UPDATE OR DELETE ON "rule_libraries" FOR EACH ROW EXECUTE FUNCTION rule_libraries_guard();
