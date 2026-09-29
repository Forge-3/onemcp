-- OMCP-1306: search console. Impressions (which capabilities a search returned, in order) and clicks (a call
-- that followed a search returning that capability).

ALTER TABLE "SearchEvent" ADD COLUMN "results" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "SearchClick" (
  "id" TEXT NOT NULL,
  "searchEventId" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "capabilityId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SearchClick_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SearchClick_position_check" CHECK ("position" >= 1)
);

CREATE INDEX "SearchClick_capabilityId_createdAt_idx" ON "SearchClick"("capabilityId", "createdAt");
CREATE INDEX "SearchClick_searchEventId_idx" ON "SearchClick"("searchEventId");
CREATE INDEX "SearchClick_orgId_createdAt_idx" ON "SearchClick"("orgId", "createdAt");

-- Impressions per capability: unnest(results) with ordinality.
CREATE INDEX "SearchEvent_results_idx" ON "SearchEvent" USING GIN ("results");

ALTER TABLE "SearchClick" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SearchClick" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "SearchClick"
  USING ("orgId" = onemcp_current_org() OR onemcp_rls_bypass())
  WITH CHECK ("orgId" = onemcp_current_org() OR onemcp_rls_bypass());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onemcp_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "SearchClick" TO onemcp_app;
  END IF;
END $$;
