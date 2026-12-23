CREATE TABLE "jobs" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "run_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "jobs_run_at_idx" ON "jobs"("run_at");

CREATE TABLE "note_lengths" (
    "note_id" UUID NOT NULL,
    "words" INTEGER NOT NULL,

    CONSTRAINT "note_lengths_pkey" PRIMARY KEY ("note_id")
);
