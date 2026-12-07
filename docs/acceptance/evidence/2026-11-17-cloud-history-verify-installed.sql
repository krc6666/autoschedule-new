-- Read-only installation and data-preservation check against the downloaded backup.
-- Results contain booleans only, never staff names or workspace contents.
select
  (select md5(coalesce(jsonb_agg(to_jsonb(w) - 'uploader_id' - 'uploader_label' order by singleton), '[]'::jsonb)::text)
    from public.autoschedule_workspace w) = 'c5ba856ade432d67855b67a2939464dc'
  and (select md5(coalesce(jsonb_agg(to_jsonb(a) order by singleton), '[]'::jsonb)::text)
    from public.autoschedule_admin a) = '6bc34809ccb7ede54b811a1adf980ce3'
  and (select md5(coalesce(jsonb_agg(to_jsonb(p) order by token), '[]'::jsonb)::text)
    from public.autoschedule_publications p) = 'ff3a70246aa5e3eaf32b97924f4cf2a2' as data_preserved,
  (select count(*) = 3 and bool_and(c.relrowsecurity)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in
      ('autoschedule_audit_entries', 'autoschedule_audit_changes', 'schedule_versions')) as rls_ready,
  not exists (select 1 from unnest(array[
    to_regprocedure('public.cloud_list_audit(bigint)'),
    to_regprocedure('public.cloud_audit_details(bigint,integer)'),
    to_regprocedure('public.cloud_list_workspace_versions()'),
    to_regprocedure('public.cloud_read_workspace_version(bigint)'),
    to_regprocedure('public.cloud_restore_workspace_version(bigint,bigint)')
  ]) f where f is null) as rpc_ready,
  (select count(*) = 2 and bool_and(tgenabled in ('O', 'A'))
    from pg_trigger where tgrelid = 'public.autoschedule_workspace'::regclass
    and tgname in ('autoschedule_workspace_audit', 'autoschedule_workspace_versions')) as triggers_ready,
  (select not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in
      ('autoschedule_audit_entries', 'autoschedule_audit_changes', 'schedule_versions')
    and (has_table_privilege('anon', c.oid, 'SELECT')
      or has_table_privilege('authenticated', c.oid, 'SELECT'))
  )) as direct_access_blocked;
