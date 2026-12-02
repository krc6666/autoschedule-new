-- Account authorization takes a SHARE row lock so revocation cannot race reads.
-- PostgREST runs STABLE RPCs in READ ONLY transactions even for POST requests.
-- Keep authorization and all reader bodies/ACLs; allow their existing row lock.
begin;
alter function public.cloud_list_audit(bigint) volatile;
alter function public.cloud_audit_details(bigint, integer) volatile;
alter function public.cloud_list_workspace_versions() volatile;
alter function public.cloud_read_workspace_version(bigint) volatile;
notify pgrst, 'reload schema';
commit;
