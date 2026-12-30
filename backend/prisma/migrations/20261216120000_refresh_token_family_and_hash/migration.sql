-- Keep only a SHA-256 digest of each refresh token. Existing sessions stay valid:
-- their tokens are hashed in place, the same way the application does it.
ALTER TABLE "RefreshToken" RENAME COLUMN "token" TO "tokenHash";
ALTER INDEX "RefreshToken_token_key" RENAME TO "RefreshToken_tokenHash_key";
UPDATE "RefreshToken" SET "tokenHash" = encode(sha256(convert_to("tokenHash", 'UTF8')), 'hex');

-- Tokens rotated from one login share a family. Existing tokens each start their own.
ALTER TABLE "RefreshToken" ADD COLUMN "familyId" TEXT, ADD COLUMN "rotatedAt" TIMESTAMP(3);
UPDATE "RefreshToken" SET "familyId" = "id";
ALTER TABLE "RefreshToken" ALTER COLUMN "familyId" SET NOT NULL;
CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");
