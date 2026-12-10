-- Deploy the code without the /client routes first. The audit rows of client views stay. 0014 to 0017 are untouched.
DROP POLICY IF EXISTS client_viewers_audit_views ON cice.audit;
DROP FUNCTION IF EXISTS cice.client_ratings(uuid, text[]), cice.client_sees(uuid), cice.client_surveys();
