-- 0044: a truthful record of asking the owner. Levels the sender cannot prove stay empty:
-- an answer proves understanding, silence proves nothing.

CREATE TABLE "owner_outreach" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "runId" TEXT,
    "threadId" TEXT,
    "askMessageId" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'app',
    "identityId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "evidence" TEXT NOT NULL DEFAULT 'none',
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "understoodAt" TIMESTAMP(3),
    "deadline" TIMESTAMP(3),
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "owner_outreach_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "owner_outreach_spaceId_userId_createdAt_idx" ON "owner_outreach"("spaceId", "userId", "createdAt");
CREATE INDEX "owner_outreach_runId_idx" ON "owner_outreach"("runId");
CREATE INDEX "owner_outreach_status_createdAt_idx" ON "owner_outreach"("status", "createdAt");
