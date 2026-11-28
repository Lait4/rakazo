-- AlterTable
ALTER TABLE "audit_events" ADD COLUMN "prevHash" TEXT;
ALTER TABLE "audit_events" ADD COLUMN "hash" TEXT NOT NULL DEFAULT '';
