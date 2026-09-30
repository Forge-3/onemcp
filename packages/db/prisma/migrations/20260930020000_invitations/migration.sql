-- OMCP-809: invitations by e-mail instead of a temporary password returned by the API.

CREATE TABLE "Invitation" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "role" "Role" NOT NULL DEFAULT 'member',
  "tokenHash" TEXT NOT NULL,
  "invitedBy" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "acceptedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Invitation_pkey" PRIMARY KEY ("id"),
  -- An invitation can never grant ownership: the first owner is the org creator.
  CONSTRAINT "Invitation_role_check" CHECK ("role" <> 'owner')
);

CREATE UNIQUE INDEX "Invitation_tokenHash_key" ON "Invitation"("tokenHash");
CREATE INDEX "Invitation_orgId_email_idx" ON "Invitation"("orgId", "email");
-- One pending invitation per (org, email); re-inviting revokes the previous one first.
CREATE UNIQUE INDEX "Invitation_pending_key" ON "Invitation"("orgId", "email")
  WHERE "acceptedAt" IS NULL AND "revokedAt" IS NULL;

ALTER TABLE "Invitation"
  ADD CONSTRAINT "Invitation_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Invitation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Invitation" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Invitation"
  USING ("orgId" = onemcp_current_org() OR onemcp_rls_bypass())
  WITH CHECK ("orgId" = onemcp_current_org() OR onemcp_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onemcp_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "Invitation" TO onemcp_app;
  END IF;
END $$;
