-- CICE wave report sign-off (GRE-8103, Release 2): an admin or researcher signs off the report of a locked version,
-- and client viewers then get that signed report only. Additive only: one table and one function.
-- One row per survey: the version signed, the report's numbers as they were signed (the client viewer's model, with
-- complementary holds), who and when. Signing again replaces the row; withdrawing deletes it. cice.audit keeps the
-- history of both.
CREATE TABLE cice.report_sign_offs (
  survey_id uuid PRIMARY KEY REFERENCES cice.surveys(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  model jsonb NOT NULL CHECK (jsonb_typeof(model) = 'object'),
  signed_by uuid NOT NULL REFERENCES cice.members(id) ON DELETE RESTRICT,
  signed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (survey_id, version) REFERENCES cice.versions(survey_id, number) ON DELETE RESTRICT
);
ALTER TABLE cice.report_sign_offs ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_report_sign_offs ON cice.report_sign_offs FOR SELECT TO cice_app
  USING (cice.can_build() OR cice.supervises(survey_id));
CREATE POLICY builders_sign_off ON cice.report_sign_offs FOR INSERT TO cice_app
  WITH CHECK (cice.can_build() AND signed_by = cice.me());
CREATE POLICY builders_sign_off_again ON cice.report_sign_offs FOR UPDATE TO cice_app
  USING (cice.can_build()) WITH CHECK (cice.can_build() AND signed_by = cice.me());
CREATE POLICY builders_withdraw ON cice.report_sign_offs FOR DELETE TO cice_app USING (cice.can_build());
GRANT SELECT, INSERT(survey_id, version, model, signed_by, signed_at), UPDATE(version, model, signed_by, signed_at), DELETE
  ON cice.report_sign_offs TO cice_app;

-- The signed reports of the caller's client's launched surveys. Empty for anyone who is not an active client viewer.
-- Client viewers never read the table: no signer, no other client's rows.
CREATE FUNCTION cice.client_reports()
  RETURNS TABLE (survey_id uuid, version integer, signed_at timestamptz, model jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.survey_id, r.version, r.signed_at, r.model
  FROM cice.report_sign_offs r JOIN cice.client_surveys() c ON c.id = r.survey_id
$$;
REVOKE ALL ON FUNCTION cice.client_reports() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cice.client_reports() TO cice_app;
