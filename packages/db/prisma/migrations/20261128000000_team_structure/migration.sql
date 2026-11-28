-- CreateTable
CREATE TABLE "teams" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "leadBotId" TEXT,
    "createdByBotId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "teams_spaceId_userId_name_key" ON "teams"("spaceId", "userId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "teams_leadBotId_key" ON "teams"("leadBotId");

-- CreateIndex
CREATE INDEX "teams_spaceId_userId_createdAt_idx" ON "teams"("spaceId", "userId", "createdAt");

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "bots" ADD COLUMN "teamId" TEXT;
ALTER TABLE "bots" ADD COLUMN "isTeamLead" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "bots" ADD COLUMN "appointedByBotId" TEXT;

-- CreateIndex
CREATE INDEX "bots_teamId_idx" ON "bots"("teamId");

-- AddForeignKey
ALTER TABLE "bots" ADD CONSTRAINT "bots_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;
