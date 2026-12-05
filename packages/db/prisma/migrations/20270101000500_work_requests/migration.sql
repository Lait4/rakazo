-- One request table for the whole chain: worker -> team lead -> chief, and work assigned back
-- down. Renaming keeps every request written before this migration.
ALTER TABLE "chief_requests" RENAME TO "work_requests";
ALTER INDEX "chief_requests_pkey" RENAME TO "work_requests_pkey";
ALTER INDEX "chief_requests_dedupeKey_key" RENAME TO "work_requests_dedupeKey_key";
ALTER INDEX "chief_requests_spaceId_status_idx" RENAME TO "work_requests_spaceId_status_idx";
ALTER INDEX "chief_requests_teamId_status_idx" RENAME TO "work_requests_teamId_status_idx";
ALTER TABLE "work_requests" RENAME CONSTRAINT "chief_requests_spaceId_fkey" TO "work_requests_spaceId_fkey";
ALTER TABLE "work_requests" RENAME CONSTRAINT "chief_requests_teamId_fkey" TO "work_requests_teamId_fkey";

ALTER TABLE "work_requests"
    ADD COLUMN "toBotId" TEXT,
    ADD COLUMN "parentId" TEXT,
    ADD COLUMN "depth" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "inputs" TEXT,
    ADD COLUMN "unknowns" TEXT,
    ADD COLUMN "acceptance" TEXT,
    ADD COLUMN "evidence" TEXT,
    ADD COLUMN "closedAt" TIMESTAMP(3);

CREATE INDEX "work_requests_toBotId_status_idx" ON "work_requests"("toBotId", "status");
CREATE INDEX "work_requests_parentId_idx" ON "work_requests"("parentId");
ALTER TABLE "work_requests" ADD CONSTRAINT "work_requests_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "work_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Requests written before this migration went to the chief of their space.
UPDATE "work_requests"
SET "toBotId" = (
    SELECT "id" FROM "bots"
    WHERE "bots"."isChief" = true AND "bots"."spaceId" = "work_requests"."spaceId"
    LIMIT 1
)
WHERE "toBotId" IS NULL;
