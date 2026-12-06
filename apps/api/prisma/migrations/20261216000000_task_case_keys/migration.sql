-- D-194: the case keys an Admin loads onto a job task (grader-only, server-side). Additive: a nullable column.
ALTER TABLE "TaskInstance" ADD COLUMN "case_keys" JSONB;
