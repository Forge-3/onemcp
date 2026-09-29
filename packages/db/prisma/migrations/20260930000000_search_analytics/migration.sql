-- OMCP-1302: agent search analytics (scrubbed text, 90 days) and operator triage of catalog gaps.

-- Orgs can keep only counters and relevance signals, never the query text.
ALTER TABLE "Org" ADD COLUMN "searchTextAnalytics" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "SearchEvent" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "keyId" TEXT,
  "queryNorm" TEXT,
  "queryHash" TEXT,
  "resultCount" INTEGER NOT NULL,
  "topId" TEXT,
  "topBm25" DOUBLE PRECISION NOT NULL,
  "topCosine" DOUBLE PRECISION NOT NULL,
  "lexicalHits" INTEGER NOT NULL,
  "filtered" BOOLEAN NOT NULL,
  "weak" BOOLEAN NOT NULL,
  "latencyMs" INTEGER NOT NULL,
  "model" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SearchEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SearchEvent_createdAt_idx" ON "SearchEvent"("createdAt");
CREATE INDEX "SearchEvent_queryHash_createdAt_idx" ON "SearchEvent"("queryHash", "createdAt");
CREATE INDEX "SearchEvent_orgId_createdAt_idx" ON "SearchEvent"("orgId", "createdAt");

CREATE TABLE "CatalogGap" (
  "id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "taskRef" TEXT,
  "note" TEXT,
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CatalogGap_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CatalogGap_status_check" CHECK ("status" IN ('open', 'planned', 'covered', 'ignored')),
  CONSTRAINT "CatalogGap_kind_check" CHECK ("kind" IN ('query', 'term'))
);

-- SearchEvent is tenant data like UsageEvent: org context or the control-plane bypass only.
ALTER TABLE "SearchEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SearchEvent" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "SearchEvent"
  USING ("orgId" = onemcp_current_org() OR onemcp_rls_bypass())
  WITH CHECK ("orgId" = onemcp_current_org() OR onemcp_rls_bypass());

-- Tables created after the first grant migration need their own grants.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onemcp_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "SearchEvent", "CatalogGap" TO onemcp_app;
  END IF;
END $$;
