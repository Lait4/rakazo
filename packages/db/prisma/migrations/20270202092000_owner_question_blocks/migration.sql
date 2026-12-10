-- What the owner refused to be asked, so the same question does not cost him twice.
CREATE TABLE "owner_question_blocks" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "owner_question_blocks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "owner_question_blocks_spaceId_userId_domain_key_key" ON "owner_question_blocks"("spaceId", "userId", "domain", "key");

CREATE INDEX "owner_question_blocks_spaceId_userId_until_idx" ON "owner_question_blocks"("spaceId", "userId", "until");
