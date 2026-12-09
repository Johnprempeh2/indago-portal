-- Export cice.links, cice.responses and cice.link_responses before rollback; this deletes them.
-- Deploy the code without the public and link routes first. 0014 (members, surveys, versions) is untouched.
DROP POLICY IF EXISTS public_reads_link_survey ON cice.surveys;
DROP POLICY IF EXISTS public_reads_link_client ON cice.clients;
DROP POLICY IF EXISTS public_reads_link_versions ON cice.versions;
REVOKE ALL ON cice.surveys, cice.clients, cice.versions FROM cice_public;
DROP TABLE IF EXISTS cice.link_responses, cice.responses, cice.links, cice.public_hits;
DROP FUNCTION IF EXISTS cice.public_hit(text, integer, integer), cice.public_quota_counts(), cice.public_survey(),
  cice.public_link(), cice.guard_response_update(), cice.refuse_response_delete();
REVOKE USAGE ON SCHEMA cice FROM cice_public;
DROP ROLE IF EXISTS cice_public;
