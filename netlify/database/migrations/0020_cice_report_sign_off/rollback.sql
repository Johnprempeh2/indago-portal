-- Deploy the code without the sign-off routes first (client viewers then download the newest report again, as in
-- 0019). Export cice.report_sign_offs before this if the sign-offs matter: dropping it loses who signed which version.
-- The report_sign_off and report_withdraw audit rows stay. 0014 to 0019 are untouched.
DROP FUNCTION IF EXISTS cice.client_reports();
DROP TABLE IF EXISTS cice.report_sign_offs;
