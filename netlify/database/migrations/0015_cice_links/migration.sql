-- CICE web link and QR self-completion (GRE-7883, server PR 3). Additive only: new tables and a new role in schema cice.
-- Public respondents never sign in. Their requests run as role cice_public, which sees only the one active link
-- named by the request's token (setting cice.link_token), its live survey and the responses started on that link.
DO $$ BEGIN CREATE ROLE cice_public NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT cice_public TO CURRENT_USER;
GRANT USAGE ON SCHEMA cice TO cice_public;

CREATE TABLE cice.links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id uuid NOT NULL REFERENCES cice.surveys(id) ON DELETE RESTRICT,
  token text NOT NULL UNIQUE CHECK (token ~ '^[A-Za-z0-9_-]{32}$'),
  kind text NOT NULL CHECK (kind IN ('open', 'single_use')),
  channel text NOT NULL CHECK (channel IN ('web', 'qr')),
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 200),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES cice.members(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX links_survey ON cice.links(survey_id, created_at);

-- One row per interview or web response. Tablet columns are filled by field sync (server PR 4).
-- `quotas` holds the quota ids a complete response counts towards, worked out by the engine when it finishes.
CREATE TABLE cice.responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id uuid NOT NULL,
  version integer NOT NULL,
  channel text NOT NULL CHECK (channel IN ('tablet', 'web', 'qr')),
  interviewer_id uuid REFERENCES cice.members(id) ON DELETE RESTRICT,
  link_id uuid REFERENCES cice.links(id) ON DELETE RESTRICT,
  device_id text CHECK (device_id IS NULL OR length(device_id) BETWEEN 1 AND 100),
  status text NOT NULL CHECK (status IN ('partial', 'complete', 'screened_out', 'over_quota')),
  over_quota boolean NOT NULL DEFAULT false,
  quotas text[] NOT NULL DEFAULT '{}',
  consent_at timestamptz NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  gps jsonb CHECK (gps IS NULL OR jsonb_typeof(gps) = 'object'),
  received_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (survey_id, version) REFERENCES cice.versions(survey_id, number) ON DELETE RESTRICT,
  CHECK ((channel = 'tablet') = (interviewer_id IS NOT NULL)),
  CHECK ((channel = 'tablet') = (link_id IS NULL)),
  CHECK ((status = 'partial') = (ended_at IS NULL))
);
CREATE INDEX responses_survey ON cice.responses(survey_id, status);
CREATE INDEX responses_link ON cice.responses(link_id) WHERE link_id IS NOT NULL;
CREATE INDEX responses_interviewer ON cice.responses(interviewer_id) WHERE interviewer_id IS NOT NULL;

-- A finished response never changes again, whoever asks.
CREATE FUNCTION cice.guard_response_update() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF old.status <> 'partial' THEN
    RAISE EXCEPTION 'finished responses cannot change' USING errcode = '23514';
  END IF;
  IF new.id <> old.id OR new.survey_id <> old.survey_id OR new.version <> old.version OR new.link_id IS DISTINCT FROM old.link_id THEN
    RAISE EXCEPTION 'response identity cannot change' USING errcode = '23514';
  END IF;
  RETURN new;
END $$;
CREATE TRIGGER guard_response_update BEFORE UPDATE ON cice.responses
  FOR EACH ROW EXECUTE FUNCTION cice.guard_response_update();
CREATE FUNCTION cice.refuse_response_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'responses cannot be deleted' USING errcode = '23514';
END $$;
CREATE TRIGGER refuse_response_delete BEFORE DELETE ON cice.responses
  FOR EACH ROW EXECUTE FUNCTION cice.refuse_response_delete();

-- The one-response check: a browser's resume key (stored only as a hash) for each response started on a link.
CREATE TABLE cice.link_responses (
  link_id uuid NOT NULL REFERENCES cice.links(id) ON DELETE RESTRICT,
  resume_key_hash text NOT NULL UNIQUE CHECK (resume_key_hash ~ '^[0-9a-f]{64}$'),
  response_id uuid NOT NULL UNIQUE REFERENCES cice.responses(id) ON DELETE RESTRICT,
  PRIMARY KEY (link_id, response_id)
);

-- Rate limit for the public routes: one fixed window per hashed caller key. Holds no answers and no addresses.
CREATE TABLE cice.public_hits (
  key text PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 120),
  window_start timestamptz NOT NULL,
  hits integer NOT NULL
);
ALTER TABLE cice.public_hits ENABLE ROW LEVEL SECURITY;

-- True while `key` has made fewer than `max_hits` calls in the current window of `seconds`; counts this call.
CREATE FUNCTION cice.public_hit(key text, max_hits integer, seconds integer) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  used integer;
BEGIN
  IF random() < 0.01 THEN
    DELETE FROM cice.public_hits WHERE window_start < now() - interval '1 day';
  END IF;
  INSERT INTO cice.public_hits AS h(key, window_start, hits) VALUES (public_hit.key, now(), 1)
  ON CONFLICT ON CONSTRAINT public_hits_pkey DO UPDATE SET
    window_start = CASE WHEN h.window_start < now() - make_interval(secs => public_hit.seconds) THEN now() ELSE h.window_start END,
    hits = CASE WHEN h.window_start < now() - make_interval(secs => public_hit.seconds) THEN 1 ELSE h.hits + 1 END
  RETURNING h.hits INTO used;
  RETURN used <= max_hits;
END $$;

-- The active link named by this request's token, and its survey. Null for an unknown or switched-off link.
CREATE FUNCTION cice.public_link() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT id FROM cice.links WHERE token = nullif(current_setting('cice.link_token', true), '') AND active
$$;
CREATE FUNCTION cice.public_survey() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT survey_id FROM cice.links WHERE token = nullif(current_setting('cice.link_token', true), '') AND active
$$;

-- Quota counts for the public link's survey: complete responses from every channel, by quota id.
CREATE FUNCTION cice.public_quota_counts() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(quota, n), '{}'::jsonb) FROM (
    SELECT q.quota, count(*)::int AS n FROM cice.responses r, unnest(r.quotas) AS q(quota)
    WHERE r.survey_id = cice.public_survey() AND r.status = 'complete' GROUP BY q.quota
  ) counted
$$;

ALTER TABLE cice.links ENABLE ROW LEVEL SECURITY;
CREATE POLICY builders_read_links ON cice.links FOR SELECT TO cice_app USING (cice.can_build());
CREATE POLICY builders_add_links ON cice.links FOR INSERT TO cice_app WITH CHECK (cice.can_build() AND created_by = cice.me());
CREATE POLICY builders_change_links ON cice.links FOR UPDATE TO cice_app USING (cice.can_build()) WITH CHECK (cice.can_build());
GRANT SELECT, INSERT(survey_id, token, kind, channel, label, created_by), UPDATE(active) ON cice.links TO cice_app;
CREATE POLICY public_reads_own_link ON cice.links FOR SELECT TO cice_public USING (id = cice.public_link());
GRANT SELECT(id, survey_id, kind, channel, active) ON cice.links TO cice_public;

ALTER TABLE cice.responses ENABLE ROW LEVEL SECURITY;
CREATE POLICY staff_read_responses ON cice.responses FOR SELECT TO cice_app USING (
  cice.can_build() OR (cice.my_role() = 'supervisor' AND cice.on_team(survey_id)) OR interviewer_id = cice.me());
GRANT SELECT ON cice.responses TO cice_app;
CREATE POLICY public_reads_link_responses ON cice.responses FOR SELECT TO cice_public USING (link_id = cice.public_link());
CREATE POLICY public_starts_responses ON cice.responses FOR INSERT TO cice_public
  WITH CHECK (link_id = cice.public_link() AND survey_id = cice.public_survey() AND status = 'partial');
CREATE POLICY public_saves_responses ON cice.responses FOR UPDATE TO cice_public
  USING (link_id = cice.public_link() AND status = 'partial') WITH CHECK (link_id = cice.public_link());
GRANT SELECT(id, survey_id, version, status, link_id),
  INSERT(survey_id, version, channel, link_id, status, consent_at, started_at),
  UPDATE(status, over_quota, quotas, ended_at, answers, received_at) ON cice.responses TO cice_public;

ALTER TABLE cice.link_responses ENABLE ROW LEVEL SECURITY;
CREATE POLICY builders_read_link_responses ON cice.link_responses FOR SELECT TO cice_app USING (cice.can_build());
GRANT SELECT(link_id, response_id) ON cice.link_responses TO cice_app;
CREATE POLICY public_link_responses ON cice.link_responses FOR SELECT TO cice_public USING (link_id = cice.public_link());
CREATE POLICY public_adds_link_responses ON cice.link_responses FOR INSERT TO cice_public WITH CHECK (link_id = cice.public_link());
GRANT SELECT, INSERT ON cice.link_responses TO cice_public;

-- The public role reads only the live survey behind its link, the client's name and brand, and its locked versions.
CREATE POLICY public_reads_link_survey ON cice.surveys FOR SELECT TO cice_public USING (id = cice.public_survey());
GRANT SELECT(id, client_id, name, status) ON cice.surveys TO cice_public;
CREATE POLICY public_reads_link_client ON cice.clients FOR SELECT TO cice_public
  USING (id = (SELECT s.client_id FROM cice.surveys s WHERE s.id = cice.public_survey()));
GRANT SELECT(id, name, accent, logo_url) ON cice.clients TO cice_public;
CREATE POLICY public_reads_link_versions ON cice.versions FOR SELECT TO cice_public USING (survey_id = cice.public_survey());
GRANT SELECT(survey_id, number, definition) ON cice.versions TO cice_public;

REVOKE ALL ON FUNCTION cice.public_hit(text, integer, integer), cice.public_link(), cice.public_survey(),
  cice.public_quota_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cice.public_hit(text, integer, integer), cice.public_link(), cice.public_survey(),
  cice.public_quota_counts() TO cice_public;
-- The table policies above call these, so both roles need them.
GRANT EXECUTE ON FUNCTION cice.public_link(), cice.public_survey() TO cice_app;
