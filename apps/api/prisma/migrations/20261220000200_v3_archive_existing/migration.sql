BEGIN;
UPDATE "Template" SET "status" = 'ARCHIVED' WHERE "status" <> 'ARCHIVED';
UPDATE "Project" SET "status" = 'ARCHIVED' WHERE "status" <> 'ARCHIVED';
COMMIT;
