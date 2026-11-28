-- CreateTable
CREATE TABLE "hire_requests" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "requestedByBotId" TEXT NOT NULL,
    "roleName" TEXT NOT NULL,
    "reason" TEXT,
    "tools" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "approvedByBotId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "hire_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hire_requests_spaceId_status_idx" ON "hire_requests"("spaceId", "status");

-- CreateIndex
CREATE INDEX "hire_requests_teamId_status_idx" ON "hire_requests"("teamId", "status");

-- AddForeignKey
ALTER TABLE "hire_requests" ADD CONSTRAINT "hire_requests_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hire_requests" ADD CONSTRAINT "hire_requests_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;
