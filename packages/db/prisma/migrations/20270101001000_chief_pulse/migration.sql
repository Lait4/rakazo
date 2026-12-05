-- AlterTable
ALTER TABLE "routines" ADD COLUMN     "pulse" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pulseAt" TIMESTAMP(3);
