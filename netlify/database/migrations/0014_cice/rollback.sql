-- Export cice.* (members, clients, surveys, versions, team, audit) before rollback; this deletes them.
-- Deploy the code without netlify/functions/cice.mjs and with the indago-only sign-in check first,
-- or CICE-only accounts keep a route that fails. indago.* is untouched.
DROP SCHEMA IF EXISTS cice CASCADE;
DROP ROLE IF EXISTS cice_app;
