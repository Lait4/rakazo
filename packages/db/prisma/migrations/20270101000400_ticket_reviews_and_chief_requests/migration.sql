-- A verdict on a ticket's evidence by a bot that did not do the work.
CREATE TABLE "ticket_reviews" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "reviewerBotId" TEXT NOT NULL,
    "assigneeBotId" TEXT,
    "verdict" TEXT NOT NULL,
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "evidenceHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ticket_reviews_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ticket_reviews_ticketId_createdAt_idx" ON "ticket_reviews"("ticketId", "createdAt");

ALTER TABLE "ticket_reviews" ADD CONSTRAINT "ticket_reviews_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ticket_reviews" ADD CONSTRAINT "ticket_reviews_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A team lead's request to the chief: permission, new bot, org change, information, budget.
CREATE TABLE "chief_requests" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "teamId" TEXT,
    "requestedByBotId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "details" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "resolution" TEXT,
    "resolvedByBotId" TEXT,
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "chief_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "chief_requests_dedupeKey_key" ON "chief_requests"("dedupeKey");
CREATE INDEX "chief_requests_spaceId_status_idx" ON "chief_requests"("spaceId", "status");
CREATE INDEX "chief_requests_teamId_status_idx" ON "chief_requests"("teamId", "status");

ALTER TABLE "chief_requests" ADD CONSTRAINT "chief_requests_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "chief_requests" ADD CONSTRAINT "chief_requests_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;
