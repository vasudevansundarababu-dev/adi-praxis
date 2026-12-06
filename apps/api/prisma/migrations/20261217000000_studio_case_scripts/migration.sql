-- D-198 (Studio v6, the time layer): a dataset version's case scripts as Authoring fetched and verified them, and a PM's
-- override of one task's case script. Additive: a new table and a nullable column; nothing existing changes.
CREATE TABLE "StudioCaseScripts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "dataset_version_id" UUID NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "note" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "cases" JSONB,
    "checked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudioCaseScripts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StudioCaseScripts_dataset_version_id_key" ON "StudioCaseScripts"("dataset_version_id");
CREATE INDEX "StudioCaseScripts_state_idx" ON "StudioCaseScripts"("state");
ALTER TABLE "StudioCaseScripts" ADD CONSTRAINT "StudioCaseScripts_dataset_version_id_fkey" FOREIGN KEY ("dataset_version_id") REFERENCES "StudioDatasetVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- The foreign-key check locks the referenced row (SELECT ... FOR KEY SHARE) as the table owner, which needs UPDATE on a
-- column; 20261212000000_template_driven_projects revoked UPDATE on StudioDatasetVersion from the owner, so on a
-- non-superuser owner (Cloud SQL) inserting a StudioCaseScripts row would fail with "permission denied" (as fixed in
-- 20260927200000_append_only_fk_check). Only the id, which nothing ever changes; the append-only trigger still rejects
-- every UPDATE and DELETE.
GRANT UPDATE ("id") ON "StudioDatasetVersion" TO CURRENT_USER;

ALTER TABLE "TaskInstance" ADD COLUMN "case_script_overrides" JSONB;
