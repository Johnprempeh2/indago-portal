-- CICE field tablets (GRE-7883, server PR 4): offline interviews synced by interviewers, survey progress for
-- supervisors, and quota counts worked out on the server. Additive only: one new table, one new column, new
-- functions, policies and grants in schema cice.

-- When the survey was closed, stamped by the database so no caller can set it. Tablet interviews started before
-- this time are still accepted for 7 days.
ALTER TABLE cice.surveys ADD COLUMN closed_at timestamptz;
-- Closed surveys refuse every update (0014), so the backfill steps round that guard for this one statement.
ALTER TABLE cice.surveys DISABLE TRIGGER guard_survey_update;
UPDATE cice.surveys SET closed_at = updated_at WHERE status = 'closed' AND closed_at IS NULL;
ALTER TABLE cice.surveys ENABLE TRIGGER guard_survey_update;
CREATE FUNCTION cice.stamp_survey_close() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  new.closed_at := CASE WHEN new.status = 'closed' THEN coalesce(old.closed_at, now()) ELSE NULL END;
  RETURN new;
END $$;
CREATE TRIGGER stamp_survey_close BEFORE UPDATE ON cice.surveys
  FOR EACH ROW EXECUTE FUNCTION cice.stamp_survey_close();

-- One row per interviewer per tablet: when it last synced and how many interviews it still holds.
CREATE TABLE cice.devices (
  device_id text NOT NULL CHECK (device_id ~ '^[A-Za-z0-9_.:-]{1,100}$'),
  member_id uuid NOT NULL REFERENCES cice.members(id) ON DELETE RESTRICT,
  last_sync_at timestamptz NOT NULL DEFAULT now(),
  pending_count integer NOT NULL DEFAULT 0 CHECK (pending_count BETWEEN 0 AND 1000000),
  PRIMARY KEY (member_id, device_id)
);

-- Team checks by role. SECURITY DEFINER so policies on team and members can use them without recursion.
CREATE FUNCTION cice.interviews_on(survey uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM cice.team t WHERE t.survey_id = survey AND t.member_id = cice.me() AND t.role = 'interviewer')
    AND cice.my_role() = 'interviewer'
$$;
CREATE FUNCTION cice.supervises(survey uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM cice.team t WHERE t.survey_id = survey AND t.member_id = cice.me() AND t.role = 'supervisor')
    AND cice.my_role() = 'supervisor'
$$;
-- True when `member` is on the team of a survey the caller supervises.
CREATE FUNCTION cice.supervises_member(member uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT cice.my_role() = 'supervisor' AND EXISTS (
    SELECT 1 FROM cice.team mine JOIN cice.team theirs ON theirs.survey_id = mine.survey_id
    WHERE mine.member_id = cice.me() AND mine.role = 'supervisor' AND theirs.member_id = member)
$$;

-- Complete responses from every channel, by quota id, for a survey the caller builds or is on the team of. It runs
-- as its owner, so interviewers get the full counts (their tablets stop full quotas with them), not only their own
-- responses. It gives nothing for a survey they are not on.
CREATE FUNCTION cice.quota_counts(survey uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(quota, n), '{}'::jsonb) FROM (
    SELECT q.quota, count(*)::int AS n FROM cice.responses r, unnest(r.quotas) AS q(quota)
    WHERE r.survey_id = survey AND r.status = 'complete' AND (cice.can_build() OR cice.on_team(survey))
    GROUP BY q.quota
  ) counted
$$;

-- Interviewers add their own finished tablet interviews, only for surveys they interview on.
CREATE POLICY interviewers_sync_responses ON cice.responses FOR INSERT TO cice_app WITH CHECK (
  channel = 'tablet' AND interviewer_id = cice.me() AND link_id IS NULL AND status <> 'partial' AND cice.interviews_on(survey_id));
GRANT INSERT(id, survey_id, version, channel, interviewer_id, device_id, status, over_quota, quotas, consent_at,
  started_at, ended_at, answers, gps) ON cice.responses TO cice_app;

ALTER TABLE cice.devices ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_devices ON cice.devices FOR SELECT TO cice_app
  USING (cice.can_build() OR member_id = cice.me() OR cice.supervises_member(member_id));
CREATE POLICY interviewers_add_devices ON cice.devices FOR INSERT TO cice_app
  WITH CHECK (member_id = cice.me() AND cice.my_role() = 'interviewer');
CREATE POLICY interviewers_change_devices ON cice.devices FOR UPDATE TO cice_app
  USING (member_id = cice.me()) WITH CHECK (member_id = cice.me() AND cice.my_role() = 'interviewer');
GRANT SELECT, INSERT(device_id, member_id, last_sync_at, pending_count), UPDATE(last_sync_at, pending_count)
  ON cice.devices TO cice_app;

-- Supervisors read the teams of the surveys they supervise and those team members' names, for the progress screen.
CREATE POLICY supervisors_read_team ON cice.team FOR SELECT TO cice_app USING (cice.supervises(survey_id));
CREATE POLICY supervisors_read_team_members ON cice.members FOR SELECT TO cice_app USING (cice.supervises_member(id));

-- Public links stop at the end of the survey's closing date as well as when it is closed.
GRANT SELECT(closes) ON cice.surveys TO cice_public;

REVOKE ALL ON FUNCTION cice.interviews_on(uuid), cice.supervises(uuid), cice.supervises_member(uuid), cice.quota_counts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cice.interviews_on(uuid), cice.supervises(uuid), cice.supervises_member(uuid), cice.quota_counts(uuid) TO cice_app;
