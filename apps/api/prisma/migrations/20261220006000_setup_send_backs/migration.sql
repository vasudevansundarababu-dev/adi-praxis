-- 20 Dec 2026: the RL Gym's "Send back to Setup".
CREATE TABLE "setup_send_backs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "send_back_id" TEXT NOT NULL,
    "export_sha256" TEXT NOT NULL,
    "requested_by_name" TEXT NOT NULL,
    "requested_by_role" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "addressed_revision" INTEGER,
    "addressed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "setup_send_backs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "setup_send_backs_status_check" CHECK ("status" IN ('OPEN', 'ADDRESSED'))
);
CREATE UNIQUE INDEX "setup_send_backs_client_id_send_back_id_key" ON "setup_send_backs"("client_id", "send_back_id");
CREATE INDEX "setup_send_backs_project_id_status_idx" ON "setup_send_backs"("project_id", "status");

-- What the RL Admin sent never changes; only OPEN -> ADDRESSED, once.
CREATE FUNCTION setup_send_backs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: DELETE on setup_send_backs' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.send_back_id IS DISTINCT FROM OLD.send_back_id OR NEW.export_sha256 IS DISTINCT FROM OLD.export_sha256
     OR NEW.requested_by_name IS DISTINCT FROM OLD.requested_by_name OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.items IS DISTINCT FROM OLD.items OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: a send-back''s words never change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'ADDRESSED' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: an addressed send-back stays addressed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER setup_send_backs_guard BEFORE UPDATE OR DELETE ON "setup_send_backs" FOR EACH ROW EXECUTE FUNCTION setup_send_backs_guard();
