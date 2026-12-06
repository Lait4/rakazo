-- 0035: what the chief can prove about reaching the owner, running out of paths, and granting
-- a team one action. Plain columns, no relations, so a row survives its bot's deletion.

CREATE TABLE "escalation_deliveries" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "botId" TEXT,
    "channel" TEXT,
    "urgency" TEXT NOT NULL DEFAULT 'today',
    "reason" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "delivered" BOOLEAN NOT NULL DEFAULT false,
    "httpStatus" INTEGER,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "escalation_deliveries_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "escalation_deliveries_spaceId_createdAt_idx" ON "escalation_deliveries"("spaceId", "createdAt");

CREATE TABLE "path_attempts" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "botId" TEXT,
    "goal" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "error" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "path_attempts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "path_attempts_spaceId_goal_idx" ON "path_attempts"("spaceId", "goal");

CREATE TABLE "permission_requests" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "teamId" TEXT,
    "fromBotId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "scope" TEXT,
    "justification" TEXT NOT NULL,
    "evidence" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decidedByBotId" TEXT,
    "decision" TEXT,
    "reason" TEXT,
    "grantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    CONSTRAINT "permission_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "permission_requests_spaceId_status_idx" ON "permission_requests"("spaceId", "status");
