CREATE TABLE "RuleStudioSetupFix" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "export_sha256" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "field" TEXT,
    "reason" TEXT NOT NULL,
    "requested_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RuleStudioSetupFix_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RuleStudioSetupFix_project_id_fkey" FOREIGN KEY ("project_id")
        REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "RuleStudioSetupFix_project_id_created_at_idx"
    ON "RuleStudioSetupFix"("project_id", "created_at");

CREATE FUNCTION refuse_rule_studio_setup_fix_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Rule Studio Setup fix requests are append-only';
END;
$$;
CREATE TRIGGER "RuleStudioSetupFix_append_only"
    BEFORE UPDATE OR DELETE ON "RuleStudioSetupFix"
    FOR EACH ROW EXECUTE FUNCTION refuse_rule_studio_setup_fix_change();
