-- CreateTable
CREATE TABLE "role_leases" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "ticketId" TEXT,
    "grantedByBotId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_leases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "role_leases_botId_expiresAt_idx" ON "role_leases"("botId", "expiresAt");
