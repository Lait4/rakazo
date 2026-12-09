-- 0045: the owner's own choices as structure, not prose: domain, key, value, confidence.

CREATE TABLE "owner_preferences" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "previousValue" TEXT,
    "confidence" INTEGER NOT NULL DEFAULT 2,
    "evidenceCount" INTEGER NOT NULL DEFAULT 1,
    "source" TEXT NOT NULL DEFAULT 'answer',
    "status" TEXT NOT NULL DEFAULT 'active',
    "lastEvidenceAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "owner_preferences_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "owner_preferences_spaceId_userId_domain_key_key" ON "owner_preferences"("spaceId", "userId", "domain", "key");
CREATE INDEX "owner_preferences_spaceId_userId_domain_idx" ON "owner_preferences"("spaceId", "userId", "domain");
