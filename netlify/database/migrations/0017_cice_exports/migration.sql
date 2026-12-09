-- CICE exports (GRE-7883, server PR 5): CSV and SPSS files built in the background and kept in the Netlify Blobs
-- store "cice-exports". Additive only: one new table with its functions, policies and grants, and one audit policy.
CREATE TABLE cice.exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id uuid NOT NULL REFERENCES cice.surveys(id) ON DELETE RESTRICT,
  format text NOT NULL CHECK (format IN ('csv', 'sav')),
  labels text NOT NULL CHECK (labels IN ('codes', 'labels')),
  -- Null exports every locked version, with the newest version's variables.
  version integer CHECK (version IS NULL OR version >= 1),
  status text NOT NULL DEFAULT 'building' CHECK (status IN ('building', 'ready', 'failed')),
  blob_key text CHECK (blob_key IS NULL OR length(blob_key) BETWEEN 1 AND 200),
  file_name text CHECK (file_name IS NULL OR file_name ~ '^[a-z0-9-]{1,100}\.(csv|sav)$'),
  bytes bigint CHECK (bytes IS NULL OR bytes >= 0),
  rows integer CHECK (rows IS NULL OR rows >= 0),
  error text CHECK (error IS NULL OR length(error) BETWEEN 1 AND 300),
  created_by uuid NOT NULL REFERENCES cice.members(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  FOREIGN KEY (survey_id, version) REFERENCES cice.versions(survey_id, number) ON DELETE RESTRICT,
  CHECK ((status = 'ready') = (blob_key IS NOT NULL AND file_name IS NOT NULL)),
  CHECK ((status = 'building') = (finished_at IS NULL))
);
CREATE INDEX exports_survey ON cice.exports(survey_id, created_at DESC);

-- A finished export never changes again, whoever asks.
CREATE FUNCTION cice.guard_export_update() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF old.status <> 'building' THEN
    RAISE EXCEPTION 'finished exports cannot change' USING errcode = '23514';
  END IF;
  RETURN new;
END $$;
CREATE TRIGGER guard_export_update BEFORE UPDATE ON cice.exports
  FOR EACH ROW EXECUTE FUNCTION cice.guard_export_update();
CREATE FUNCTION cice.refuse_export_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'exports cannot be deleted' USING errcode = '23514';
END $$;
CREATE TRIGGER refuse_export_delete BEFORE DELETE ON cice.exports
  FOR EACH ROW EXECUTE FUNCTION cice.refuse_export_delete();

-- Admins, researchers and the survey's supervisors export. Interviewers and client viewers never do.
CREATE FUNCTION cice.can_export(survey uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT cice.can_build() OR cice.supervises(survey)
$$;

-- Builders see every export; a supervisor sees the ones they asked for, while they supervise the survey.
-- Only the member who asked for an export builds it (the background build runs as them).
ALTER TABLE cice.exports ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_exports ON cice.exports FOR SELECT TO cice_app
  USING (cice.can_build() OR (created_by = cice.me() AND cice.supervises(survey_id)));
CREATE POLICY add_exports ON cice.exports FOR INSERT TO cice_app
  WITH CHECK (created_by = cice.me() AND status = 'building' AND cice.can_export(survey_id));
CREATE POLICY build_own_exports ON cice.exports FOR UPDATE TO cice_app
  USING (created_by = cice.me() AND cice.can_export(survey_id)) WITH CHECK (created_by = cice.me());
GRANT SELECT, INSERT(survey_id, format, labels, version, created_by),
  UPDATE(status, blob_key, file_name, bytes, rows, error, started_at, finished_at) ON cice.exports TO cice_app;

-- Supervisors write the audit rows for their own exports and downloads (builders already write any audit row).
CREATE POLICY supervisors_audit_exports ON cice.audit FOR INSERT TO cice_app
  WITH CHECK (actor = cice.me() AND action IN ('export', 'export_download') AND cice.supervises(survey_id));

REVOKE ALL ON FUNCTION cice.can_export(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cice.can_export(uuid) TO cice_app;
