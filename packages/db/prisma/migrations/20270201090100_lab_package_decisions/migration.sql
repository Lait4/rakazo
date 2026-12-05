-- Our change (0033): one record per proposal package the chief must decide on.
-- The chief accepts, rejects, or asks for another lab round; it never edits a number, a method
-- or the evidence hash. A pending package whose deadline passed is not approved by silence.
CREATE TABLE "lab_packages" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "packageHash" TEXT NOT NULL,
    "labHash" TEXT NOT NULL,
    "proposedByBotId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decidedByBotId" TEXT,
    "decisionReason" TEXT,
    "missingEvidence" TEXT,
    "expiresAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_packages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "lab_packages_spaceId_packageHash_key" ON "lab_packages"("spaceId", "packageHash");
CREATE INDEX "lab_packages_spaceId_status_idx" ON "lab_packages"("spaceId", "status");
