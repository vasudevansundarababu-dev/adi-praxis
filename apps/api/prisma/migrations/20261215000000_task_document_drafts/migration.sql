-- E-027 §7: "Author with AI from my document" runs on v2 tasks (additive).
CREATE TABLE "TaskDocumentDraft" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "client_id" UUID NOT NULL,
    "task_instance_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "source_ids" JSONB NOT NULL DEFAULT '[]',
    "case_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "stage" TEXT NOT NULL DEFAULT 'fit',
    "model" TEXT,
    "prompt_version" TEXT NOT NULL,
    "fit" JSONB,
    "items" JSONB NOT NULL DEFAULT '[]',
    "problems" JSONB NOT NULL DEFAULT '[]',
    "notes" TEXT,
    "judgements" JSONB,
    "error" JSONB,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "requested_by_id" UUID NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "shown_at" TIMESTAMP(3),
    "judged_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskDocumentDraft_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TaskDocumentDraft_task_instance_id_created_at_idx" ON "TaskDocumentDraft"("task_instance_id", "created_at");

ALTER TABLE "TaskDocumentDraft" ADD CONSTRAINT "TaskDocumentDraft_task_instance_id_fkey" FOREIGN KEY ("task_instance_id") REFERENCES "TaskInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
