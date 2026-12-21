-- CreateTable
CREATE TABLE "VisitorUsage" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "costMicroUsd" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VisitorUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VisitorUsage_month_idx" ON "VisitorUsage"("month");

-- CreateIndex
CREATE INDEX "VisitorUsage_createdAt_idx" ON "VisitorUsage"("createdAt");
