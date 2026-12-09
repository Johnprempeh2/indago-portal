-- Deploy the code without the report routes first. The audit rows of report downloads stay. 0014 to 0018 are untouched.
DROP POLICY IF EXISTS report_downloads_audit ON cice.audit;
