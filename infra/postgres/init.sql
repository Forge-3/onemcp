-- Rozszerzenia wymagane przez onemcp (uruchamiane przy pierwszym starcie wolumenu)
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Rola aplikacyjna (NIE właściciel tabel, NIE superuser) — dzięki temu działa RLS.
-- Hasło tylko dla dev. W prod rolę tworzy się poza repo (patrz infra/README.md).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'onemcp_app') THEN
    CREATE ROLE onemcp_app LOGIN PASSWORD 'onemcp_app' NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO onemcp_app;
