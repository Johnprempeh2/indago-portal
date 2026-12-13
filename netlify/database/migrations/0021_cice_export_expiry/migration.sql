-- CICE export expiry (GRE-8440): export files are kept for 30 days, then the daily cice-export-expiry function deletes
-- them from the Netlify Blobs store "cice-exports". Additive only: one column, one check, and a wider update guard.
-- The row stays as the record of who exported what; expired_at says when its file was deleted. The 30 days lives in
-- code (EXPORT_KEEP_DAYS in netlify/functions/cice/exports.mjs), not here.
ALTER TABLE cice.exports ADD COLUMN expired_at timestamptz;
ALTER TABLE cice.exports ADD CONSTRAINT exports_expired_ready CHECK (expired_at IS NULL OR status = 'ready');

-- A finished export still never changes, with one exception: a ready export's file may be marked deleted, once, and
-- nothing else on the row changes with it. cice_app has no grant on expired_at; only the scheduled job sets it.
CREATE OR REPLACE FUNCTION cice.guard_export_update() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF old.status = 'building' THEN
    RETURN new;
  END IF;
  IF old.status = 'ready' AND old.expired_at IS NULL AND new.expired_at IS NOT NULL
      AND to_jsonb(new) - 'expired_at' = to_jsonb(old) - 'expired_at' THEN
    RETURN new;
  END IF;
  RAISE EXCEPTION 'finished exports cannot change' USING errcode = '23514';
END $$;
