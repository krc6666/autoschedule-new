-- READ ONLY. Keep false for the one-row size check; switch to true only to export.
-- The CSV contains private data. Keep it local. This is not a full database backup.
with settings as (
  select false as export_data, 12288 as block_bytes, 99 as max_blocks
), snapshot as materialized (
  select convert_to(jsonb_build_object(
    'createdAt', statement_timestamp(),
    'workspace', coalesce((select jsonb_agg(to_jsonb(w) order by w.singleton) from public.autoschedule_workspace w), '[]'::jsonb),
    'admin', coalesce((select jsonb_agg(to_jsonb(a) order by a.singleton) from public.autoschedule_admin a), '[]'::jsonb),
    'publications', coalesce((select jsonb_agg(to_jsonb(p) order by p.token) from public.autoschedule_publications p), '[]'::jsonb),
    'versions', coalesce((select jsonb_agg(to_jsonb(v) order by v.id) from public.schedule_versions v), '[]'::jsonb),
    'auditEntries', coalesce((select jsonb_agg(to_jsonb(a) order by a.id) from public.autoschedule_audit_entries a), '[]'::jsonb),
    'auditChanges', coalesce((select jsonb_agg(to_jsonb(a) order by a.entry_id, a.ordinal) from public.autoschedule_audit_changes a), '[]'::jsonb),
    'editorSessions', coalesce((select jsonb_agg(to_jsonb(s) order by s.user_id) from public.autoschedule_editor_sessions s), '[]'::jsonb),
    'oldAcquireFunction', pg_get_functiondef('public.cloud_acquire_editor_session(text,boolean)'::regprocedure)
  )::text, 'UTF8') as payload
), compressed as materialized (
  select payload, extensions.pgp_sym_encrypt_bytea(payload, 'autoschedule-backup-format',
    'compress-algo=1,compress-level=6,cipher-algo=aes256') as packed
  from snapshot
), sized as (
  select settings.*, payload, packed, octet_length(packed) as packed_bytes,
    1 + (octet_length(packed) - 1) / block_bytes as block_count
  from compressed cross join settings
), output as (
  select 0 as position, case
    when block_count > max_blocks then format('TOO_LARGE:%s:%s', packed_bytes, block_bytes * max_blocks)
    when not export_data then format('READY:%s:%s', packed_bytes, block_bytes * max_blocks)
    else format('AUTOSCHEDULE_BACKUP_PGP:%s:%s:%s:%s', octet_length(payload), packed_bytes,
      block_count, encode(sha256(payload), 'hex'))
  end as backup_line
  from sized
  union all
  select position, format('block:%s:%s', position,
    replace(encode(substring(packed from (position - 1) * block_bytes + 1 for block_bytes), 'base64'), E'\n', ''))
  from sized cross join lateral generate_series(1,
    case when export_data and block_count <= max_blocks then block_count else 0 end
  ) as blocks(position)
)
select backup_line from output order by position;
