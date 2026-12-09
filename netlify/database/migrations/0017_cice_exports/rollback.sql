-- Export cice.exports first if you need the record of who exported what: this deletes it. The audit rows for exports
-- and downloads stay. The files in the Netlify Blobs store "cice-exports" are not touched; delete them there if they
-- must go. Deploy the code without the export routes and the cice-export-background function first. 0014 to 0016 are
-- untouched.
DROP POLICY IF EXISTS supervisors_audit_exports ON cice.audit;
DROP TABLE IF EXISTS cice.exports;
DROP FUNCTION IF EXISTS cice.can_export(uuid), cice.guard_export_update(), cice.refuse_export_delete();
