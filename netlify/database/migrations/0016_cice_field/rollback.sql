-- Export cice.devices and the tablet rows of cice.responses (channel = 'tablet') before rollback if you need them:
-- this deletes the devices table and the close stamp. Tablet responses stay but can no longer be synced.
-- Deploy the code without the field and progress routes first. 0014 and 0015 are untouched.
REVOKE SELECT(closes) ON cice.surveys FROM cice_public;
DROP POLICY IF EXISTS supervisors_read_team_members ON cice.members;
DROP POLICY IF EXISTS supervisors_read_team ON cice.team;
DROP POLICY IF EXISTS interviewers_sync_responses ON cice.responses;
REVOKE INSERT(id, interviewer_id, device_id, gps) ON cice.responses FROM cice_app;
REVOKE INSERT(survey_id, version, channel, status, over_quota, quotas, consent_at, started_at, ended_at, answers)
  ON cice.responses FROM cice_app;
DROP TABLE IF EXISTS cice.devices;
DROP FUNCTION IF EXISTS cice.quota_counts(uuid), cice.supervises_member(uuid), cice.supervises(uuid), cice.interviews_on(uuid);
DROP TRIGGER IF EXISTS stamp_survey_close ON cice.surveys;
DROP FUNCTION IF EXISTS cice.stamp_survey_close();
ALTER TABLE cice.surveys DROP COLUMN IF EXISTS closed_at;
