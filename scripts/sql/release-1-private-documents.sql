-- Additive schema only. Stop writers and confirm the database identity first.
BEGIN;
CREATE TABLE "PrivateDocument" (
  "id" TEXT NOT NULL,
  "filename" TEXT NOT NULL,
  "sha256" TEXT NOT NULL,
  "legacyPath" TEXT,
  "ownerId" TEXT,
  "bookingId" TEXT,
  "kind" TEXT,
  "recordId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PrivateDocument_pkey" PRIMARY KEY ("id")
);
COMMIT;
