-- CreateTable
CREATE TABLE "chief_agenda_items" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "why" TEXT NOT NULL DEFAULT '',
    "impact" INTEGER NOT NULL DEFAULT 3,
    "cost" INTEGER NOT NULL DEFAULT 3,
    "status" TEXT NOT NULL DEFAULT 'open',
    "source" TEXT NOT NULL DEFAULT '',
    "note" TEXT,
    "reopenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "chief_agenda_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "chief_agenda_items_spaceId_status_reopenAt_idx" ON "chief_agenda_items"("spaceId", "status", "reopenAt");

-- CreateIndex
CREATE INDEX "chief_agenda_items_botId_status_idx" ON "chief_agenda_items"("botId", "status");

-- AddForeignKey
ALTER TABLE "chief_agenda_items" ADD CONSTRAINT "chief_agenda_items_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chief_agenda_items" ADD CONSTRAINT "chief_agenda_items_botId_fkey" FOREIGN KEY ("botId") REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
