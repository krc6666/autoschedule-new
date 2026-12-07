-- Run in the project's Supabase SQL Editor BEFORE the install script.
-- Download the result and keep it locally. It contains private workspace data.
-- This is a database data backup, not an app restore-file format.
select jsonb_pretty(jsonb_build_object(
  'createdAt', now(),
  'workspace', coalesce((select jsonb_agg(to_jsonb(w)) from public.autoschedule_workspace w), '[]'::jsonb),
  'admin', coalesce((select jsonb_agg(to_jsonb(a)) from public.autoschedule_admin a), '[]'::jsonb),
  'publications', coalesce((select jsonb_agg(to_jsonb(p)) from public.autoschedule_publications p), '[]'::jsonb)
)) as database_data_backup;
