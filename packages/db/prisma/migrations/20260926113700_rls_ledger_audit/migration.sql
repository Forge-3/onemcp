-- OMCP-102 / OMCP-501 / OMCP-901: RLS, append-only ledger & audit, balancing constraint, grants.

-- Extensions (idempotent; docker init.sql also creates them)
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ── Global ledger accounts: one per type (orgId NULL). Org accounts: one per (org, type).
CREATE UNIQUE INDEX "LedgerAccount_orgId_type_key" ON "LedgerAccount" ("orgId", "type") NULLS NOT DISTINCT;

CREATE OR REPLACE FUNCTION onemcp_immutable_join(text[]) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT array_to_string($1, ' ') $$;

-- ── Full-text search column for capabilities (used by pg-side search fallback)
ALTER TABLE "Capability"
  ADD COLUMN "tsv" tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce("capabilityId", '')), 'A') ||
    setweight(to_tsvector('english', coalesce("title", '')), 'A') ||
    setweight(to_tsvector('english', coalesce("summary", '')), 'B') ||
    setweight(to_tsvector('simple', onemcp_immutable_join("tags")), 'B')
  ) STORED;
CREATE INDEX "Capability_tsv_idx" ON "Capability" USING GIN ("tsv");

-- ── RLS helpers
CREATE OR REPLACE FUNCTION onemcp_current_org() RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.org_id', true), '') $$;
CREATE OR REPLACE FUNCTION onemcp_rls_bypass() RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('app.rls_bypass', true), '') = 'on' $$;

-- ── Tenant tables: ENABLE + FORCE RLS (FORCE applies policies to the table owner too)
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'Membership','ApiKey','Credential','Policy','LedgerAccount','LedgerTransaction','LedgerEntry',
    'Reservation','UsageEvent','TopUp','Invoice','AuditEvent'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING ("orgId" = onemcp_current_org() OR onemcp_rls_bypass()) '
      'WITH CHECK ("orgId" = onemcp_current_org() OR onemcp_rls_bypass())', t);
  END LOOP;
END $$;

ALTER TABLE "Org" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Org" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Org"
  USING ("id" = onemcp_current_org() OR onemcp_rls_bypass())
  WITH CHECK ("id" = onemcp_current_org() OR onemcp_rls_bypass());

-- ── Append-only: LedgerEntry, LedgerTransaction, AuditEvent
CREATE OR REPLACE FUNCTION onemcp_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'onemcp: % on % is forbidden (append-only)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER ledger_entry_append_only BEFORE UPDATE OR DELETE ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION onemcp_forbid_mutation();
CREATE TRIGGER ledger_tx_append_only BEFORE UPDATE OR DELETE ON "LedgerTransaction"
  FOR EACH ROW EXECUTE FUNCTION onemcp_forbid_mutation();
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON "AuditEvent"
  FOR EACH ROW EXECUTE FUNCTION onemcp_forbid_mutation();
CREATE TRIGGER ledger_entry_no_truncate BEFORE TRUNCATE ON "LedgerEntry"
  FOR EACH STATEMENT EXECUTE FUNCTION onemcp_forbid_mutation();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON "AuditEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION onemcp_forbid_mutation();

-- ── Double entry: every transaction must sum to 0 at COMMIT (deferred constraint trigger)
CREATE OR REPLACE FUNCTION onemcp_check_tx_balanced() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE total numeric;
DECLARE n int;
BEGIN
  SELECT coalesce(sum("amountMicros"), 0), count(*) INTO total, n FROM "LedgerEntry" WHERE "txId" = NEW."txId";
  IF total <> 0 OR n < 2 THEN
    RAISE EXCEPTION 'onemcp: ledger transaction % is unbalanced (sum=%, entries=%)', NEW."txId", total, n
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER ledger_tx_balanced AFTER INSERT ON "LedgerEntry"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION onemcp_check_tx_balanced();

-- ── Grants for the application role (created by infra/postgres/init.sql or ops)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onemcp_app') THEN
    GRANT USAGE ON SCHEMA public TO onemcp_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO onemcp_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO onemcp_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON "LedgerEntry", "LedgerTransaction", "AuditEvent" FROM onemcp_app;
    IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
      REVOKE ALL ON "_prisma_migrations" FROM onemcp_app;
    END IF;
  END IF;
END $$;
