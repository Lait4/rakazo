-- 0049: one place for everything known about the owner, at any truth level.
-- A different value for the same key is written beside the first and the first is marked
-- contradicted; nothing is deleted and nothing is averaged away.

CREATE TABLE "owner_dossier_items" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'fact',
    "truth" TEXT NOT NULL DEFAULT 'claimed',
    "source" TEXT NOT NULL DEFAULT 'owner',
    "sourceRef" TEXT,
    "confidence" INTEGER NOT NULL DEFAULT 2,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validUntil" TIMESTAMP(3),
    "supersededById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "owner_dossier_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "owner_dossier_items_spaceId_userId_key_value_key" ON "owner_dossier_items"("spaceId", "userId", "key", "value");
CREATE INDEX "owner_dossier_items_spaceId_userId_key_idx" ON "owner_dossier_items"("spaceId", "userId", "key");
