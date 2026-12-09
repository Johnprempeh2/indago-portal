-- CICE survey platform (GRE-7883). Its own schema and role, so a CICE account never reaches indago.* data.
-- Additive only: no existing table changes. Responses, links and exports come with their routes in later migrations.
CREATE SCHEMA cice;
DO $$ BEGIN CREATE ROLE cice_app NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT cice_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA cice TO cice_app;

CREATE TABLE cice.clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  accent text NOT NULL DEFAULT '#1f4e79' CHECK (accent ~ '^#[0-9a-fA-F]{6}$'),
  logo_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX clients_name ON cice.clients(lower(name));

CREATE TABLE cice.members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text UNIQUE,
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  role text NOT NULL CHECK (role IN ('admin', 'researcher', 'supervisor', 'interviewer', 'client_viewer')),
  client_id uuid REFERENCES cice.clients(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  invited_by uuid REFERENCES cice.members(id) ON DELETE RESTRICT,
  signed_in_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((role = 'client_viewer') = (client_id IS NOT NULL))
);

-- Who is calling. Only active members count; an inactive member is nobody.
CREATE FUNCTION cice.me() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT id FROM cice.members
  WHERE user_id = nullif(current_setting('cice.user_id', true), '') AND active
$$;
CREATE FUNCTION cice.my_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT role FROM cice.members
  WHERE user_id = nullif(current_setting('cice.user_id', true), '') AND active
$$;
CREATE FUNCTION cice.my_client() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT client_id FROM cice.members
  WHERE user_id = nullif(current_setting('cice.user_id', true), '') AND active
$$;
CREATE FUNCTION cice.can_build() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(cice.my_role() IN ('admin', 'researcher'), false)
$$;

ALTER TABLE cice.clients ENABLE ROW LEVEL SECURITY;
CREATE POLICY staff_read_clients ON cice.clients FOR SELECT TO cice_app
  USING (cice.my_role() IN ('admin', 'researcher', 'supervisor', 'interviewer') OR id = cice.my_client());
CREATE POLICY admin_adds_clients ON cice.clients FOR INSERT TO cice_app WITH CHECK (cice.my_role() = 'admin');
GRANT SELECT, INSERT(name, accent) ON cice.clients TO cice_app;

ALTER TABLE cice.members ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_members ON cice.members FOR SELECT TO cice_app
  USING (cice.can_build() OR user_id = nullif(current_setting('cice.user_id', true), ''));
CREATE POLICY admin_invites ON cice.members FOR INSERT TO cice_app
  WITH CHECK (cice.my_role() = 'admin' AND invited_by = cice.me());
CREATE POLICY admin_changes_members ON cice.members FOR UPDATE TO cice_app
  USING (cice.my_role() = 'admin') WITH CHECK (cice.my_role() = 'admin');
GRANT SELECT, INSERT(email, name, role, client_id, invited_by), UPDATE(role, client_id, active)
  ON cice.members TO cice_app;

CREATE TABLE cice.surveys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES cice.clients(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  service text NOT NULL CHECK (length(trim(service)) BETWEEN 1 AND 200),
  wave text NOT NULL CHECK (length(trim(wave)) BETWEEN 1 AND 100),
  target integer CHECK (target IS NULL OR target BETWEEN 1 AND 1000000),
  closes date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'closed')),
  previous_survey_id uuid REFERENCES cice.surveys(id) ON DELETE RESTRICT,
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  row_version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES cice.members(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX surveys_client ON cice.surveys(client_id, created_at DESC);

-- Interviewers and supervisors are assigned per survey.
CREATE TABLE cice.team (
  survey_id uuid NOT NULL REFERENCES cice.surveys(id) ON DELETE RESTRICT,
  member_id uuid NOT NULL REFERENCES cice.members(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('interviewer', 'supervisor')),
  PRIMARY KEY (survey_id, member_id)
);
CREATE INDEX team_member ON cice.team(member_id);

CREATE FUNCTION cice.on_team(survey uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM cice.team t WHERE t.survey_id = survey AND t.member_id = cice.me())
$$;

ALTER TABLE cice.surveys ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_surveys ON cice.surveys FOR SELECT TO cice_app
  USING (cice.can_build() OR (cice.my_role() IN ('supervisor', 'interviewer') AND cice.on_team(id)));
CREATE POLICY builders_add_surveys ON cice.surveys FOR INSERT TO cice_app
  WITH CHECK (cice.can_build() AND created_by = cice.me());
CREATE POLICY builders_change_surveys ON cice.surveys FOR UPDATE TO cice_app
  USING (cice.can_build()) WITH CHECK (cice.can_build());
GRANT SELECT, INSERT(client_id, name, service, wave, target, closes, previous_survey_id, draft, created_by),
  UPDATE(target, closes, status, draft, row_version, updated_at) ON cice.surveys TO cice_app;

-- A closed survey never changes again in Release 1, whoever asks.
CREATE FUNCTION cice.guard_survey_update() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF old.status = 'closed' THEN
    RAISE EXCEPTION 'survey is closed' USING errcode = '23514';
  END IF;
  RETURN new;
END $$;
CREATE TRIGGER guard_survey_update BEFORE UPDATE ON cice.surveys
  FOR EACH ROW EXECUTE FUNCTION cice.guard_survey_update();

ALTER TABLE cice.team ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_team ON cice.team FOR SELECT TO cice_app USING (cice.can_build() OR member_id = cice.me());
CREATE POLICY builders_add_team ON cice.team FOR INSERT TO cice_app WITH CHECK (cice.can_build());
CREATE POLICY builders_remove_team ON cice.team FOR DELETE TO cice_app USING (cice.can_build());
GRANT SELECT, INSERT, DELETE ON cice.team TO cice_app;

-- "Launch and lock": a locked version is never changed or removed.
CREATE TABLE cice.versions (
  survey_id uuid NOT NULL REFERENCES cice.surveys(id) ON DELETE RESTRICT,
  number integer NOT NULL CHECK (number >= 1),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  locked_at timestamptz NOT NULL DEFAULT now(),
  locked_by uuid NOT NULL REFERENCES cice.members(id) ON DELETE RESTRICT,
  PRIMARY KEY (survey_id, number)
);
ALTER TABLE cice.versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_versions ON cice.versions FOR SELECT TO cice_app
  USING (EXISTS (SELECT 1 FROM cice.surveys s WHERE s.id = survey_id));
CREATE POLICY builders_lock_versions ON cice.versions FOR INSERT TO cice_app
  WITH CHECK (cice.can_build() AND locked_by = cice.me());
GRANT SELECT, INSERT(survey_id, number, definition, hash, locked_by) ON cice.versions TO cice_app;

CREATE FUNCTION cice.refuse_version_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'locked versions cannot change' USING errcode = '23514';
END $$;
CREATE TRIGGER refuse_version_change BEFORE UPDATE OR DELETE ON cice.versions
  FOR EACH ROW EXECUTE FUNCTION cice.refuse_version_change();

-- Audit trail: create, draft save, launch, close, wave, settings, team and member changes.
CREATE TABLE cice.audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor uuid NOT NULL REFERENCES cice.members(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 40),
  survey_id uuid REFERENCES cice.surveys(id) ON DELETE RESTRICT,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_survey ON cice.audit(survey_id, id DESC);
ALTER TABLE cice.audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY builders_read_audit ON cice.audit FOR SELECT TO cice_app USING (cice.can_build());
CREATE POLICY builders_write_audit ON cice.audit FOR INSERT TO cice_app
  WITH CHECK (cice.can_build() AND actor = cice.me());
GRANT SELECT, INSERT(actor, action, survey_id, detail) ON cice.audit TO cice_app;
CREATE FUNCTION cice.refuse_audit_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'audit rows cannot change' USING errcode = '23514';
END $$;
CREATE TRIGGER refuse_audit_change BEFORE UPDATE OR DELETE ON cice.audit
  FOR EACH ROW EXECUTE FUNCTION cice.refuse_audit_change();

REVOKE ALL ON FUNCTION cice.me(), cice.my_role(), cice.my_client(), cice.can_build(), cice.on_team(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cice.me(), cice.my_role(), cice.my_client(), cice.can_build(), cice.on_team(uuid) TO cice_app;
