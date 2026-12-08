ALTER TABLE "Project" ADD COLUMN "delegated_approval_provenance" JSONB;
ALTER TABLE "PolicyLibraryExport" ADD COLUMN "approval_provenance" JSONB;
