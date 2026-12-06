-- E-030 (the owner's "both, start with B", 2 Dec 2026): each "Import from design" on a project's Setup tab. It records the
-- design run, the file's fingerprint and what the import filled: the versions it saved, the rules it added and the SOPs
-- it expects. Those are what each value's provenance ("From design run …") and the SOP library's "Text needed" rows
-- read. Additive only.
CREATE TABLE "ProjectDesignImport" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "design_run" TEXT NOT NULL,
    "bank" TEXT,
    "file_sha256" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectDesignImport_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProjectDesignImport_sha_check" CHECK ("file_sha256" ~ '^[0-9a-f]{64}$')
);
CREATE INDEX "ProjectDesignImport_client_id_project_id_idx" ON "ProjectDesignImport"("client_id", "project_id");
CREATE INDEX "ProjectDesignImport_project_id_created_at_idx" ON "ProjectDesignImport"("project_id", "created_at");

-- Append-only, enforced in the database, like the setup content it records.
CREATE TRIGGER "ProjectDesignImport_append_only" BEFORE UPDATE OR DELETE ON "ProjectDesignImport" FOR EACH ROW EXECUTE FUNCTION praxis_append_only();
CREATE TRIGGER "ProjectDesignImport_no_truncate" BEFORE TRUNCATE ON "ProjectDesignImport" FOR EACH STATEMENT EXECUTE FUNCTION praxis_no_truncate();
REVOKE UPDATE, DELETE ON "ProjectDesignImport" FROM PUBLIC;
REVOKE UPDATE, DELETE ON "ProjectDesignImport" FROM CURRENT_USER;
