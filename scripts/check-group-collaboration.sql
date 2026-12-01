-- Read-only metadata preflight; no email, user id or business payload output.
with checks as (
 select
   to_regclass('public.autoschedule_accounts') is not null as accounts_installed,
   to_regclass('public.autoschedule_scope_revisions') is not null as scopes_installed,
   to_regprocedure('public.cloud_load_scopes(text)') is not null as read_installed,
   to_regprocedure('public.cloud_check_account_access(text,text,boolean,boolean)') is not null as access_check_installed,
   to_regprocedure('public.cloud_save_scopes(text,bigint,jsonb)') is not null as save_installed
), details as (
 select *,case when accounts_installed and scopes_installed then
   (select count(*)=3 from public.autoschedule_scope_revisions)
   and (select count(*)=1 from public.autoschedule_accounts where is_admin)
   and not exists(select 1 from public.autoschedule_admin a left join public.autoschedule_accounts n on n.user_id=a.user_id
     where n.user_id is null or not n.is_admin or n.status<>'approved')
   and not has_function_privilege('authenticated','public.cloud_save_workspace_locked(bigint,jsonb,text)','execute')
   and not has_function_privilege('authenticated','public.cloud_load_workspace()','execute')
   and not has_function_privilege('anon','public.cloud_read_publication(uuid)','execute')
   and not has_table_privilege('authenticated','public.autoschedule_accounts','select')
   and not has_table_privilege('authenticated','public.autoschedule_workspace','select')
   and (select bool_and(relrowsecurity) from pg_class where oid in ('public.autoschedule_accounts'::regclass,'public.autoschedule_scope_revisions'::regclass))
 else false end as boundaries_checked from checks
)
select jsonb_build_object('ready',accounts_installed and scopes_installed and read_installed and save_installed and access_check_installed and boundaries_checked,
 'accountsInstalled',accounts_installed,'scopesInstalled',scopes_installed,'readInstalled',read_installed,'saveInstalled',save_installed,'accessCheckInstalled',access_check_installed,'boundariesChecked',boundaries_checked) from details;
