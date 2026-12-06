BEGIN;

-- The two histories use the same names for incompatible workflows. Keep
-- both datasets intact and restore the deployed names for existing clients.
ALTER TABLE public."SmeNeed" RENAME TO "LegacySmeNeed";
ALTER TABLE public."LegacySmeNeed" RENAME CONSTRAINT "SmeNeed_pkey" TO "LegacySmeNeed_pkey";
ALTER TRIGGER "SmeNeed_append_only" ON public."LegacySmeNeed" RENAME TO "LegacySmeNeed_append_only";
ALTER TRIGGER "SmeNeed_no_truncate" ON public."LegacySmeNeed" RENAME TO "LegacySmeNeed_no_truncate";

ALTER TABLE public."RlGymProjectExport" RENAME TO "LegacyRlGymProjectExport";
ALTER TABLE public."LegacyRlGymProjectExport" RENAME CONSTRAINT "RlGymProjectExport_pkey" TO "LegacyRlGymProjectExport_pkey";
ALTER INDEX public."RlGymProjectExport_project_id_created_at_idx" RENAME TO "LegacyRlGymProjectExport_project_id_created_at_idx";
ALTER TRIGGER "RlGymProjectExport_append_only" ON public."LegacyRlGymProjectExport" RENAME TO "LegacyRlGymProjectExport_append_only";
ALTER TRIGGER "RlGymProjectExport_no_truncate" ON public."LegacyRlGymProjectExport" RENAME TO "LegacyRlGymProjectExport_no_truncate";

DO $$
BEGIN
    IF to_regclass('authoring_deployed_stage."RlGymProjectExport"') IS NOT NULL THEN
        ALTER TABLE authoring_deployed_stage."RlGymProjectExport" SET SCHEMA public;
        ALTER TABLE authoring_deployed_stage."SmeNeed" SET SCHEMA public;
    END IF;
END $$;

DROP SCHEMA authoring_deployed_stage;

COMMIT;
