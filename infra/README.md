# infra/

- `postgres/init.sql`: rozszerzenia (`vector`, `pgcrypto`, `pg_trgm`) ładowane przy pierwszym starcie wolumenu.
- Później: `k6/` (testy obciążeniowe, OMCP-902), `helm/` (on-prem, OMCP-905).
