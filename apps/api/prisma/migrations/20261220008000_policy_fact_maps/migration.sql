-- 20 Dec 2026: a library's fact maps (one current map per set of case kinds), imported by the Admin, and the maps each
-- published revision carries.
CREATE TABLE "policy_fact_maps" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "client_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "map" JSONB NOT NULL,
  "case_kinds" TEXT[] NOT NULL,
  "sha256" TEXT NOT NULL,
  "facts" INTEGER NOT NULL,
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "policy_fact_maps_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "policy_fact_maps_project_id_version_key" ON "policy_fact_maps"("project_id", "version");
ALTER TABLE "PolicyLibraryExport" ADD COLUMN "fact_maps" JSONB;
