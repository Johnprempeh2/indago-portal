-- CICE wave reports (GRE-7883, server PR 8, Release 2): PowerPoint and PDF files built on request from the dashboard's
-- numbers. Additive only: one audit policy. Builders already write any audit row; this lets supervisors (on their own
-- surveys) and client viewers (on their own client's launched surveys) write the row for a report they download.
CREATE POLICY report_downloads_audit ON cice.audit FOR INSERT TO cice_app
  WITH CHECK (actor = cice.me() AND action = 'report_download' AND (cice.supervises(survey_id) OR cice.client_sees(survey_id)));
