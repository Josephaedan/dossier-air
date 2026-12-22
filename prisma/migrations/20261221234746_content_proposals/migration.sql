-- CreateEnum
CREATE TYPE "ProposedChange" AS ENUM ('ADDED', 'EDITED', 'DELETED');

-- AlterTable
ALTER TABLE "PortfolioEntry" ADD COLUMN     "baseline" TEXT,
ADD COLUMN     "original" TEXT,
ADD COLUMN     "proposal" "ProposedChange",
ADD COLUMN     "pushedHash" TEXT;

-- CreateTable
CREATE TABLE "ContentProposal" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "prNumber" INTEGER,
    "prUrl" TEXT,
    "committedAt" TIMESTAMP(3),
    "error" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "rerun" BOOLEAN NOT NULL DEFAULT false,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContentProposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ContentProposal_profileId_key" ON "ContentProposal"("profileId");

-- AddForeignKey
ALTER TABLE "ContentProposal" ADD CONSTRAINT "ContentProposal_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
