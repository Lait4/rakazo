-- CreateTable
CREATE TABLE "owner_observations" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "fact" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "confidence" INTEGER NOT NULL DEFAULT 1,
    "createdByBotId" TEXT NOT NULL,
    "supersededById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "owner_observations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "playbook_entries" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "why" TEXT,
    "evidence" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'trial',
    "confidence" INTEGER NOT NULL DEFAULT 1,
    "observationId" TEXT,
    "experimentId" TEXT,
    "createdByBotId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "playbook_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_verifications" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "claim" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "playbookEntryId" TEXT,
    "checkedByBotId" TEXT NOT NULL,
    "runId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "improvement_experiments" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "hypothesis" TEXT NOT NULL,
    "change" TEXT NOT NULL,
    "baseline" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "acceptance" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "result" TEXT,
    "evidence" TEXT,
    "playbookEntryId" TEXT,
    "createdByBotId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "improvement_experiments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "owner_observations_spaceId_status_createdAt_idx" ON "owner_observations"("spaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "playbook_entries_spaceId_status_updatedAt_idx" ON "playbook_entries"("spaceId", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "claim_verifications_spaceId_createdAt_idx" ON "claim_verifications"("spaceId", "createdAt");

-- CreateIndex
CREATE INDEX "claim_verifications_playbookEntryId_idx" ON "claim_verifications"("playbookEntryId");

-- CreateIndex
CREATE INDEX "improvement_experiments_spaceId_status_startedAt_idx" ON "improvement_experiments"("spaceId", "status", "startedAt");
