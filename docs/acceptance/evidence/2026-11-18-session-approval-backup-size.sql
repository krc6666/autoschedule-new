-- READ ONLY: metadata only; does not return workspace/private row contents.
-- estimated_rows is a statistics estimate, not an exact backup row count.
-- storage_size includes table, indexes and TOAST; it is not export file size.
select
  relname as table_name,
  pg_size_pretty(pg_total_relation_size(relid)) as storage_size,
  n_live_tup as estimated_rows
from pg_stat_user_tables
where schemaname = 'public'
  and relname in (
    'autoschedule_workspace',
    'autoschedule_admin',
    'autoschedule_publications',
    'schedule_versions',
    'autoschedule_audit_entries',
    'autoschedule_audit_changes',
    'autoschedule_editor_sessions'
  )
order by relname;
