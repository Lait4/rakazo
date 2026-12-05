-- CreateTable
CREATE TABLE "grants" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "scope" TEXT,
    "source" TEXT NOT NULL DEFAULT 'owner',
    "grantedByUserId" TEXT,
    "grantedByBotId" TEXT,
    "granteeBotId" TEXT NOT NULL,
    "reason" TEXT,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "grants_dedupeKey_key" ON "grants"("dedupeKey");

-- CreateIndex
CREATE INDEX "grants_spaceId_action_granteeBotId_idx" ON "grants"("spaceId", "action", "granteeBotId");

-- CreateIndex
CREATE INDEX "grants_spaceId_granteeBotId_idx" ON "grants"("spaceId", "granteeBotId");

-- AddForeignKey
ALTER TABLE "grants" ADD CONSTRAINT "grants_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grants" ADD CONSTRAINT "grants_grantedByUserId_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grants" ADD CONSTRAINT "grants_grantedByBotId_fkey" FOREIGN KEY ("grantedByBotId") REFERENCES "bots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grants" ADD CONSTRAINT "grants_granteeBotId_fkey" FOREIGN KEY ("granteeBotId") REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
