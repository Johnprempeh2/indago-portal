-- Deploy the code without the cice-export-expiry function and the expiry checks first. This forgets which export
-- files were deleted; their downloads still answer 410 because the files are gone from "cice-exports". The guard goes
-- back to 0017's: no finished export changes. 0017 to 0020 are otherwise untouched.
CREATE OR REPLACE FUNCTION cice.guard_export_update() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF old.status <> 'building' THEN
    RAISE EXCEPTION 'finished exports cannot change' USING errcode = '23514';
  END IF;
  RETURN new;
END $$;
ALTER TABLE cice.exports DROP CONSTRAINT IF EXISTS exports_expired_ready;
ALTER TABLE cice.exports DROP COLUMN IF EXISTS expired_at;
