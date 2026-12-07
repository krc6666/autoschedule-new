-- READ ONLY. Run before the approval migration; export the result as CSV.
-- Keep the exported file locally: it contains private workspace and audit data.
-- This preserves data and the old acquisition function for recovery planning.
-- It is NOT an app restore file or a complete database/schema backup.
select jsonb_pretty(jsonb_build_object(
  'createdAt', now(),
  'workspace', coalesce((select jsonb_agg(to_jsonb(w)) from public.autoschedule_workspace w), '[]'::jsonb),
  'admin', coalesce((select jsonb_agg(to_jsonb(a)) from public.autoschedule_admin a), '[]'::jsonb),
  'publications', coalesce((select jsonb_agg(to_jsonb(p)) from public.autoschedule_publications p), '[]'::jsonb),
  'versions', coalesce((select jsonb_agg(to_jsonb(v)) from public.schedule_versions v), '[]'::jsonb),
  'auditEntries', coalesce((select jsonb_agg(to_jsonb(a)) from public.autoschedule_audit_entries a), '[]'::jsonb),
  'auditChanges', coalesce((select jsonb_agg(to_jsonb(a)) from public.autoschedule_audit_changes a), '[]'::jsonb),
  'editorSessions', coalesce((select jsonb_agg(to_jsonb(s)) from public.autoschedule_editor_sessions s), '[]'::jsonb),
  'oldAcquireFunction', pg_get_functiondef('public.cloud_acquire_editor_session(text,boolean)'::regprocedure)
)) as database_data_backup;
