-- OMCP-1201: connector ownership, visibility and revenue share.
-- Platform connectors keep ownerOrgId NULL and visibility 'public'. Developer connectors belong to an
-- org and are 'private' until a platform reviewer publishes them.

CREATE TYPE "ConnectorVisibility" AS ENUM ('private', 'public');

ALTER TABLE "Connector"
  ADD COLUMN "ownerOrgId" TEXT,
  ADD COLUMN "visibility" "ConnectorVisibility" NOT NULL DEFAULT 'public',
  ADD COLUMN "revenueShareBps" INTEGER;

ALTER TABLE "Connector"
  ADD CONSTRAINT "Connector_ownerOrgId_fkey"
  FOREIGN KEY ("ownerOrgId") REFERENCES "Org"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "Connector_ownerOrgId_idx" ON "Connector"("ownerOrgId");

-- A private connector without an owner would be invisible to everyone.
ALTER TABLE "Connector"
  ADD CONSTRAINT "Connector_private_needs_owner_check"
  CHECK ("visibility" = 'public' OR "ownerOrgId" IS NOT NULL);

ALTER TABLE "Connector"
  ADD CONSTRAINT "Connector_revenue_share_bps_check"
  CHECK ("revenueShareBps" IS NULL OR "revenueShareBps" BETWEEN 0 AND 10000);

-- ── RLS. Public connectors are readable by everyone; private ones only by the owning org. Writes need
-- either the owning org context or the system bypass (control plane, `withSystem`).
ALTER TABLE "Connector" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Connector" FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_visibility ON "Connector"
  USING ("visibility" = 'public' OR "ownerOrgId" = onemcp_current_org() OR onemcp_rls_bypass())
  WITH CHECK ("ownerOrgId" = onemcp_current_org() OR onemcp_rls_bypass());

-- Versions and capabilities inherit visibility from their connector. RLS of the referenced table applies
-- inside the sub-select, so a private manifest cannot be read through the side door.
ALTER TABLE "ConnectorVersion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ConnectorVersion" FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_visibility ON "ConnectorVersion"
  USING (onemcp_rls_bypass()
    OR EXISTS (SELECT 1 FROM "Connector" c WHERE c."id" = "ConnectorVersion"."connectorId"))
  WITH CHECK (onemcp_rls_bypass()
    OR EXISTS (SELECT 1 FROM "Connector" c WHERE c."id" = "ConnectorVersion"."connectorId"
      AND c."ownerOrgId" = onemcp_current_org()));

ALTER TABLE "Capability" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Capability" FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_visibility ON "Capability"
  USING (onemcp_rls_bypass()
    OR EXISTS (SELECT 1 FROM "ConnectorVersion" v WHERE v."id" = "Capability"."connectorVersionId"))
  WITH CHECK (onemcp_rls_bypass()
    OR EXISTS (SELECT 1 FROM "ConnectorVersion" v
      JOIN "Connector" c ON c."id" = v."connectorId"
      WHERE v."id" = "Capability"."connectorVersionId" AND c."ownerOrgId" = onemcp_current_org()));
