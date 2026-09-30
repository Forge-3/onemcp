-- OMCP-904: TOTP second factor for platform admins (and any user who opts in).

CREATE TABLE "UserMfa" (
  "userId" TEXT NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "iv" BYTEA NOT NULL,
  "authTag" BYTEA NOT NULL,
  "dekWrapped" BYTEA NOT NULL,
  "kmsProvider" TEXT NOT NULL,
  "kmsKeyId" TEXT NOT NULL,
  "enabledAt" TIMESTAMP(3),
  "lastStep" BIGINT,
  "recoveryHashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserMfa_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "UserMfa"
  ADD CONSTRAINT "UserMfa_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onemcp_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "UserMfa" TO onemcp_app;
  END IF;
END $$;
