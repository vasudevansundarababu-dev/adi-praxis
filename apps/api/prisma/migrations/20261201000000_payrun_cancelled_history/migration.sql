-- Preserve cancelled runs' actual date ranges while allowing a replacement.
DROP INDEX "PayRun_client_id_period_start_key";
CREATE UNIQUE INDEX "PayRun_active_week_key" ON "PayRun" ("client_id", "period_start") WHERE "status" <> 'CANCELLED';
CREATE INDEX "PayRun_client_id_period_start_idx" ON "PayRun" ("client_id", "period_start");
