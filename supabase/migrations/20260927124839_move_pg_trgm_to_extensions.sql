-- Keep extension-owned objects out of the exposed public schema.
-- `pg_trgm` is used by finance_entities_search_idx; moving the extension does
-- not rebuild or invalidate the existing index because PostgreSQL tracks the
-- operator class by OID.
create schema if not exists extensions;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE e.extname = 'pg_trgm'
      AND n.nspname <> 'extensions'
  ) THEN
    ALTER EXTENSION pg_trgm SET SCHEMA extensions;
  END IF;
END
$$;
