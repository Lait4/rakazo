-- 0050: a bounded search. The internet is an ocean, so a campaign names its goal, its waves and
-- the budget that ends it, and every probe keeps the inference that produced it.

CREATE TABLE "search_campaigns" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "stoppedReason" TEXT,
    "budgetProbes" INTEGER NOT NULL DEFAULT 12,
    "budgetTokens" INTEGER NOT NULL DEFAULT 200000,
    "spentProbes" INTEGER NOT NULL DEFAULT 0,
    "spentTokens" INTEGER NOT NULL DEFAULT 0,
    "emptyWaves" INTEGER NOT NULL DEFAULT 0,
    "wave" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    CONSTRAINT "search_campaigns_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "search_campaigns_spaceId_userId_status_idx" ON "search_campaigns"("spaceId", "userId", "status");

CREATE TABLE "search_leads" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "why" TEXT NOT NULL DEFAULT '',
    "cost" INTEGER NOT NULL DEFAULT 1,
    "priority" INTEGER NOT NULL DEFAULT 2,
    "status" TEXT NOT NULL DEFAULT 'new',
    "wave" INTEGER NOT NULL DEFAULT 0,
    "result" TEXT,
    "observedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "search_leads_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "search_leads_campaignId_status_priority_idx" ON "search_leads"("campaignId", "status", "priority");
ALTER TABLE "search_leads" ADD CONSTRAINT "search_leads_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "search_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
