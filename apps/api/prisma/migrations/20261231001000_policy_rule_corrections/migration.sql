CREATE TABLE "policy_rule_corrections" (
    "project_id" UUID NOT NULL,
    "sha256" TEXT NOT NULL,
    "client_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "actor_name" TEXT NOT NULL,
    "source_revision" INTEGER NOT NULL,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "receipt" JSONB NOT NULL,
    CONSTRAINT "policy_rule_corrections_pkey" PRIMARY KEY ("project_id", "sha256")
);
CREATE INDEX "policy_rule_corrections_project_id_requested_at_idx"
    ON "policy_rule_corrections"("project_id", "requested_at");
