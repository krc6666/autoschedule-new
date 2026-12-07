-- READ ONLY. Run after the approval migration in the same Supabase project.
-- No session acquisition, writes, account identifiers or business data output.
with functions(signature, client_callable) as (values
  ('public.cloud_request_editor_session(text,text)', true),
  ('public.cloud_poll_editor_request(text,text)', true),
  ('public.cloud_decide_editor_request(text,text,boolean)', true),
  ('public.cloud_cancel_editor_request(text,text)', true),
  ('public.cloud_lock_editor_account(text)', false),
  ('public.cloud_editor_request_json(public.autoschedule_editor_requests)', false)
), resolved_functions as (
  select signature, client_callable,
    case when signature like '%cloud_editor_request_json%'
      and to_regclass('public.autoschedule_editor_requests') is null then null
      else to_regprocedure(signature) end as function_oid
  from functions
), function_checks as (
  select signature,
    function_oid is not null as installed,
    coalesce(not has_function_privilege('anon', function_oid, 'execute'), false) as anonymous_denied,
    coalesce(has_function_privilege('authenticated', function_oid, 'execute') = client_callable, false) as authenticated_scope_correct
  from resolved_functions
), tables(name) as (values
  ('public.autoschedule_editor_sessions'), ('public.autoschedule_editor_requests')
), table_checks as (
  select name, to_regclass(name) is not null as installed,
    coalesce((select relrowsecurity from pg_class where oid = to_regclass(name)), false) as rls_enabled,
    coalesce(not has_table_privilege('anon', to_regclass(name), 'select,insert,update,delete'), false) as anonymous_denied,
    coalesce(not has_table_privilege('authenticated', to_regclass(name), 'select,insert,update,delete'), false) as direct_client_access_denied
  from tables
), takeover_check as (
  select coalesce((
    select prosrc not like '%coalesce(p_takeover%'
      and prosrc like '%cloud_lock_editor_account%'
      and prosrc like '%raise exception ''SESSION_ACTIVE''%'
    from pg_proc where oid = to_regprocedure('public.cloud_acquire_editor_session(text,boolean)')
  ), false) as forced_takeover_blocked
)
select jsonb_build_object(
  'approval_functions', (select jsonb_agg(to_jsonb(f)) from function_checks f),
  'session_tables', (select jsonb_agg(to_jsonb(t)) from table_checks t),
  'forced_takeover_blocked', (select forced_takeover_blocked from takeover_check),
  'ready',
    (select bool_and(installed and anonymous_denied and authenticated_scope_correct) from function_checks)
    and (select bool_and(installed and rls_enabled and anonymous_denied and direct_client_access_denied) from table_checks)
    and (select forced_takeover_blocked from takeover_check),
  'auth_single_session_setting', 'Not checked: inspect Auth settings separately',
  'live_two_device_acceptance', 'Not checked: run the browser scenario after deployment'
) as session_approval_installation_check;
