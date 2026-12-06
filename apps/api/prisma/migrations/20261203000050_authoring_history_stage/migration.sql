BEGIN;

-- Free the two shared names before the earlier main-line migrations run on a
-- database that already applied the deployed lineage. Keep the original tables
-- with their constraints, triggers and grants intact.
CREATE SCHEMA authoring_deployed_stage;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public."_prisma_migrations"
        WHERE migration_name = '20261204000000_benchmark_rlgym_studio'
          AND finished_at IS NOT NULL AND rolled_back_at IS NULL
    ) THEN
        ALTER TABLE public."RlGymProjectExport" SET SCHEMA authoring_deployed_stage;
        ALTER TABLE public."SmeNeed" SET SCHEMA authoring_deployed_stage;
    END IF;
END $$;

COMMIT;
