-- CICE client viewers (GRE-7883, server PR 7, Release 2): a read-only dashboard of their own client's launched
-- surveys. Additive only: three functions and one audit policy. No table policy changes: client viewers still cannot
-- read surveys, versions or responses directly. They get the survey list and the few answer keys the dashboard
-- counts through these functions, and every dashboard view they open is written to cice.audit.

-- The caller's client's launched surveys (live or closed), each with its newest locked version. Empty for anyone
-- who is not an active client viewer.
CREATE FUNCTION cice.client_surveys()
  RETURNS TABLE (id uuid, name text, service text, wave text, status text, closes date, version integer, definition jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.name, s.service, s.wave, s.status, s.closes, v.number, v.definition
  FROM cice.surveys s
  JOIN LATERAL (SELECT number, definition FROM cice.versions WHERE survey_id = s.id ORDER BY number DESC LIMIT 1) v ON true
  WHERE cice.my_role() = 'client_viewer' AND s.client_id = cice.my_client() AND s.status IN ('live', 'closed')
$$;

CREATE FUNCTION cice.client_sees(survey uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM cice.client_surveys() c WHERE c.id = survey)
$$;

-- The answers the dashboard counts, one row per complete response of a survey the caller sees. Only keys that name a
-- rating or single-choice question, or a loop, of the newest locked version; inside a loop, only those question keys
-- of each pass. Free text and every other answer stay in the database.
CREATE FUNCTION cice.client_ratings(survey uuid, keys text[]) RETURNS SETOF jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH def AS (
    SELECT c.definition FROM cice.client_surveys() c WHERE c.id = survey
  ), questions AS (
    SELECT k FROM def, unnest(keys) AS k WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(def.definition -> 'questions') q
      WHERE q ->> 'id' = k AND q ->> 'type' IN ('single', 'dropdown', 'csat', 'loyalty', 'nps'))
  ), loops AS (
    SELECT k FROM def, unnest(keys) AS k WHERE jsonb_typeof(def.definition -> 'loops') = 'array'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(def.definition -> 'loops') l WHERE l ->> 'id' = k)
  )
  SELECT (SELECT coalesce(jsonb_object_agg(q.k, r.answers -> q.k), '{}'::jsonb) FROM questions q WHERE r.answers ? q.k)
    || (SELECT coalesce(jsonb_object_agg(l.k, (
          SELECT coalesce(jsonb_object_agg(pass.key, (
              SELECT coalesce(jsonb_object_agg(q.k, pass.value -> q.k), '{}'::jsonb) FROM questions q
              WHERE jsonb_typeof(pass.value) = 'object' AND pass.value ? q.k)), '{}'::jsonb)
          FROM jsonb_each(r.answers -> l.k) pass)), '{}'::jsonb)
        FROM loops l WHERE jsonb_typeof(r.answers -> l.k) = 'object')
  FROM cice.responses r
  WHERE r.survey_id = survey AND r.status = 'complete' AND EXISTS (SELECT 1 FROM def)
$$;

-- Client viewers write the audit rows for their own dashboard views, on their own client's surveys only.
CREATE POLICY client_viewers_audit_views ON cice.audit FOR INSERT TO cice_app
  WITH CHECK (actor = cice.me() AND action = 'client_view' AND cice.client_sees(survey_id));

REVOKE ALL ON FUNCTION cice.client_surveys(), cice.client_sees(uuid), cice.client_ratings(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cice.client_surveys(), cice.client_sees(uuid), cice.client_ratings(uuid, text[]) TO cice_app;
