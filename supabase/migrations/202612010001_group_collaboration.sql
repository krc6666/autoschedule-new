-- Incremental migration. Back up the complete database BEFORE installation.
-- Original workspace, admin, audit, versions and leases are retained byte-for-byte.
begin;
create table public.autoschedule_accounts (
  user_id uuid primary key references auth.users(id) on delete restrict,
  display_name text not null default '' check(char_length(display_name)<=80),
  requested_group text check(requested_group in ('A','B')),
  group_id text check(group_id in ('A','B')),
  can_write boolean not null default false,
  status text not null default 'pending' check(status in ('pending','approved','disabled')),
  is_admin boolean not null default false,
  updated_at timestamptz not null default now(),
  check(status<>'approved' or is_admin or group_id is not null)
);
-- Only the already-established administrator retains admin rights.
insert into public.autoschedule_accounts(user_id,display_name,status,is_admin,can_write)
  select u.id,case when a.user_id is null then '' else '管理员' end,case when a.user_id is null then 'pending' else 'approved' end,
    a.user_id is not null,a.user_id is not null
  from auth.users u left join public.autoschedule_admin a on a.user_id=u.id;
create table public.autoschedule_scope_revisions (
  scope text primary key check(scope in ('shared','A','B')),
  revision bigint not null check(revision>=0)
);
insert into public.autoschedule_scope_revisions select s,coalesce((select version from public.autoschedule_workspace where singleton),0)
  from unnest(array['shared','A','B']) s;
alter table public.autoschedule_accounts enable row level security;
alter table public.autoschedule_scope_revisions enable row level security;
revoke all on public.autoschedule_accounts,public.autoschedule_scope_revisions from public,anon,authenticated;

create function public.cloud_account_json(a public.autoschedule_accounts) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',a.user_id,'name',a.display_name,'status',a.status,
 'groupId',a.group_id,'requestedGroup',a.requested_group,'canWrite',a.can_write,'admin',a.is_admin)
$$;
create function public.cloud_account_status() returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.autoschedule_accounts%rowtype;
begin
 if auth.uid() is null then raise exception 'ACCOUNT_FORBIDDEN' using errcode='42501'; end if;
 insert into public.autoschedule_accounts(user_id) values(auth.uid()) on conflict do nothing;
 select * into a from public.autoschedule_accounts where user_id=auth.uid();
 return public.cloud_account_json(a);
end $$;
create function public.cloud_require_account() returns public.autoschedule_accounts
language plpgsql security definer set search_path='' as $$
declare a public.autoschedule_accounts%rowtype;
begin
 -- SHARE locks serialize permission revocation against every in-flight operation.
 select * into a from public.autoschedule_accounts where user_id=auth.uid() for share;
 if not found or a.status<>'approved' then raise exception 'ACCOUNT_FORBIDDEN' using errcode='42501'; end if;
 return a;
end $$;
create or replace function public.cloud_require_admin() returns void
language plpgsql security definer set search_path='' as $$
declare a public.autoschedule_accounts%rowtype;
begin
 a:=public.cloud_require_account();
 if not a.is_admin then raise exception 'ADMIN_REQUIRED' using errcode='42501'; end if;
end $$;
create function public.cloud_apply_account(p_group text,p_name text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 perform public.cloud_account_status();
 if p_group is null or p_group not in ('A','B') or p_name is null or char_length(trim(p_name)) not between 1 and 80 then
   raise exception 'INVALID_APPLICATION'; end if;
 -- Auth owns email verification; unverified identities cannot submit applications.
 if not exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null) then
   raise exception 'EMAIL_VERIFICATION_REQUIRED' using errcode='42501'; end if;
 update public.autoschedule_accounts set requested_group=p_group,display_name=trim(p_name),updated_at=now()
   where user_id=auth.uid() and status='pending';
 return public.cloud_account_status();
end $$;
create or replace function public.cloud_lock_editor_account(p_session_id text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if p_session_id is null or char_length(trim(p_session_id)) not between 16 and 200 then raise exception 'SESSION_INVALID'; end if;
 perform 1 from public.autoschedule_accounts where user_id=auth.uid() for update;
 perform public.cloud_require_account();
end $$;
create or replace function public.cloud_require_editor_session(p_session_id text) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform public.cloud_require_account();
 if p_session_id is null then raise exception 'SESSION_REQUIRED'; end if;
 perform 1 from public.autoschedule_editor_sessions where user_id=auth.uid()
   and session_id=trim(p_session_id) and expires_at>now() for share;
 if not found then raise exception 'SESSION_EXPIRED'; end if;
end $$;
create or replace function public.cloud_touch_editor_session(p_session_id text) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform public.cloud_lock_editor_account(p_session_id);
 perform public.cloud_require_editor_session(p_session_id);
 update public.autoschedule_editor_sessions set last_seen_at=now(),expires_at=now()+interval '90 seconds' where user_id=auth.uid();
end $$;
create or replace function public.cloud_release_editor_session(p_session_id text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null then raise exception 'ACCOUNT_FORBIDDEN' using errcode='42501'; end if;
 delete from public.autoschedule_editor_sessions where user_id=auth.uid() and session_id=trim(p_session_id);
end $$;
create function public.cloud_list_accounts(p_session_id text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 perform public.cloud_require_editor_session(p_session_id); perform public.cloud_require_admin();
 -- Discover pre-existing Auth accounts without silently approving them.
 insert into public.autoschedule_accounts(user_id) select id from auth.users on conflict do nothing;
 return (select coalesce(jsonb_agg(public.cloud_account_json(a)||jsonb_build_object('email',u.email) order by a.updated_at desc),'[]')
   from public.autoschedule_accounts a join auth.users u on u.id=a.user_id);
end $$;
create function public.cloud_manage_account(p_session_id text,p_user_id uuid,p_group text,p_write boolean,p_status text) returns void
language plpgsql security definer set search_path='' as $$
declare target public.autoschedule_accounts%rowtype;
begin
 perform public.cloud_require_editor_session(p_session_id); perform public.cloud_require_admin();
 if p_status is null or p_status not in ('pending','approved','disabled') or p_write is null
   or (p_status='approved' and (p_group is null or p_group not in ('A','B'))) then raise exception 'INVALID_ACCOUNT'; end if;
 insert into public.autoschedule_accounts(user_id) values(p_user_id) on conflict do nothing;
 select * into target from public.autoschedule_accounts where user_id=p_user_id for update;
 if target.is_admin then raise exception 'ORIGINAL_ADMIN_PROTECTED'; end if;
 if p_status='approved' and not exists(select 1 from auth.users where id=p_user_id and email_confirmed_at is not null) then
   raise exception 'EMAIL_VERIFICATION_REQUIRED' using errcode='42501'; end if;
 update public.autoschedule_accounts set group_id=p_group,can_write=p_write,status=p_status,updated_at=now() where user_id=p_user_id;
 -- A page holding a previous scope must reconnect and receive a fresh projection.
 if (target.group_id,target.can_write,target.status) is distinct from (p_group,p_write,p_status) then
   delete from public.autoschedule_editor_sessions where user_id=p_user_id;
   update public.autoschedule_editor_requests set status='cancelled' where user_id=p_user_id and status='pending';
 end if;
end $$;
-- A newly acquired lease must not revive a page holding a previous scope.
-- NULL session checks identity metadata only, before resuming an expired lease.
create function public.cloud_check_account_access(p_session_id text,p_group text,p_write boolean,p_admin boolean) returns void
language plpgsql security definer set search_path='' as $$
declare a public.autoschedule_accounts%rowtype;
begin
 a:=public.cloud_require_account();
 if (a.group_id,a.can_write,a.is_admin) is distinct from (p_group,p_write,p_admin) then
   raise exception 'ACCOUNT_ACCESS_CHANGED' using errcode='42501'; end if;
 if p_session_id is not null then perform public.cloud_require_editor_session(p_session_id); end if;
end $$;
revoke all on function public.cloud_check_account_access(text,text,boolean,boolean) from public,anon,authenticated;
grant execute on function public.cloud_check_account_access(text,text,boolean,boolean) to authenticated;

create function public.cloud_online_accounts(p_session_id text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 perform public.cloud_require_editor_session(p_session_id);
 return (select coalesce(jsonb_agg(jsonb_build_object('id',a.user_id,'name',a.display_name,
   'groupId',a.group_id,'canWrite',a.can_write,'admin',a.is_admin) order by a.display_name,a.user_id),'[]')
   from public.autoschedule_editor_sessions s join public.autoschedule_accounts a on a.user_id=s.user_id
   where s.expires_at>now() and a.status='approved' and a.user_id<>auth.uid());
end $$;

-- Build a scoped envelope. Never return root projections containing another group.
create function public.cloud_load_scopes(p_session_id text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.autoschedule_accounts%rowtype; result jsonb;
begin
 perform public.cloud_require_editor_session(p_session_id); a:=public.cloud_require_account();
 -- One statement snapshot includes the canonical payload and every revision.
 select jsonb_build_object('version',case when a.is_admin then coalesce(w.version,0)
   else coalesce((select revision from public.autoschedule_scope_revisions where scope=a.group_id),0) end,
   'versions',(select jsonb_object_agg(scope,revision) from public.autoschedule_scope_revisions where a.is_admin or scope in ('shared',a.group_id)),
   'model',case when w.model is null then null else jsonb_build_object('version',12,'activeGroupId',case when a.is_admin then w.model->>'activeGroupId' else a.group_id end,
    'updatedAt',w.model->'updatedAt','shared',w.model->'shared','groups',
     case when a.is_admin then w.model->'groups' else jsonb_build_object(a.group_id,w.model->'groups'->a.group_id) end) end)
   into result from (select 1) x left join public.autoschedule_workspace w on w.singleton;
 return result;
end $$;

create function public.cloud_save_scopes(p_session_id text,p_shared_revision bigint,p_changes jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.autoschedule_accounts%rowtype; k text; r bigint; sh bigint; w public.autoschedule_workspace%rowtype;
 next_model jsonb; changed_shared boolean; field text;
 group_fields constant text[]:=array['flightLeaderCoverageHistory','flightSeasonOverrides','flightPlanConfirmations','halfRestSelections','leaveTypes','flights','staff','positionRules','settings','history','dutyRosterOverrides','latePriorityFrequencyAdjustments','ordinaryPriorityFrequencyAdjustments','assignments','activeScheduleDate','schedulePolicyStale','scheduleRuleFingerprint'];
begin
 perform public.cloud_require_editor_session(p_session_id); a:=public.cloud_require_account();
 if not a.can_write then raise exception 'WRITE_FORBIDDEN' using errcode='42501'; end if;
 if p_changes is null or jsonb_typeof(p_changes)<>'object' or p_changes='{}'::jsonb then raise exception 'INVALID_SCOPE_CHANGES'; end if;
 for k in select jsonb_object_keys(p_changes) loop
   if k not in ('shared','A','B') or (not a.is_admin and k is distinct from a.group_id) then raise exception 'GROUP_FORBIDDEN' using errcode='42501'; end if;
 end loop;
 changed_shared:=p_changes ? 'shared';
 if changed_shared and not (p_changes ? 'A' and p_changes ? 'B') then raise exception 'SHARED_REQUIRES_ALL_GROUPS'; end if;
 -- Fixed lock order shared -> A -> B -> canonical workspace. Independent group
 -- writers share the shared dependency lock and compare only their own revision.
 if changed_shared then select revision into sh from public.autoschedule_scope_revisions where scope='shared' for update;
 else select revision into sh from public.autoschedule_scope_revisions where scope='shared' for share; end if;
 if p_shared_revision is distinct from sh then raise exception 'WORKSPACE_CONFLICT: shared' using errcode='40001'; end if;
 foreach k in array array['shared','A','B'] loop
   if not p_changes ? k then continue; end if;
   select revision into r from public.autoschedule_scope_revisions where scope=k for update;
   if jsonb_typeof(p_changes->k->'revision') is distinct from 'number' or (p_changes->k->>'revision') !~ '^[0-9]+$'
     or (p_changes->k->>'revision')::bigint is distinct from r then raise exception 'WORKSPACE_CONFLICT' using errcode='40001'; end if;
   if jsonb_typeof(p_changes->k->'document') is distinct from 'object' then raise exception 'INVALID_WORKSPACE'; end if;
   for field in select jsonb_object_keys(p_changes->k->'document') loop
     if (k='shared' and field not in ('templates','weeklyFlightPlans','flightIdentitySchemaVersion','flightIdentities'))
       or (k<>'shared' and not field=any(group_fields)) then raise exception 'INVALID_WORKSPACE'; end if;
   end loop;
 end loop;
 select * into w from public.autoschedule_workspace where singleton for update;
 if not found then
   if not a.is_admin or not (p_changes ? 'shared' and p_changes ? 'A' and p_changes ? 'B') then raise exception 'ADMIN_INITIALIZATION_REQUIRED'; end if;
   next_model:=jsonb_build_object('version',12,'groups','{}'::jsonb);
 else next_model:=w.model; end if;
 foreach k in array array['shared','A','B'] loop
   if not p_changes ? k then continue; end if;
   if k='shared' then next_model:=jsonb_set(next_model,'{shared}',p_changes->k->'document');
   else next_model:=jsonb_set(next_model,array['groups',k],p_changes->k->'document'); end if;
   update public.autoschedule_scope_revisions set revision=revision+1 where scope=k;
 end loop;
 -- Reconstruct root projection exclusively from canonical selected group facts.
 next_model:=(next_model-group_fields) || (next_model->'groups'->'A') || jsonb_build_object('activeGroupId','A',
  'templates',next_model->'shared'->'templates','weeklyFlightPlans',next_model->'shared'->'weeklyFlightPlans','updatedAt',now());
 if jsonb_typeof(next_model->'shared'->'templates') is distinct from 'array'
  or jsonb_typeof(next_model->'shared'->'weeklyFlightPlans') is distinct from 'array' then raise exception 'INVALID_WORKSPACE'; end if;
 foreach k in array array['A','B'] loop
   if jsonb_typeof(next_model->'groups'->k->'staff') is distinct from 'array'
    or jsonb_typeof(next_model->'groups'->k->'assignments') is distinct from 'array'
    or jsonb_typeof(next_model->'groups'->k->'history') is distinct from 'array'
    or jsonb_typeof(next_model->'groups'->k->'settings') is distinct from 'object' then raise exception 'INVALID_WORKSPACE'; end if;
 end loop;
 if w.version is null then insert into public.autoschedule_workspace(singleton,version,model) values(true,1,next_model);
 else update public.autoschedule_workspace set version=version+1,model=next_model,updated_at=now() where singleton; end if;
 return public.cloud_load_scopes(p_session_id);
end $$;

-- Close every legacy full-package write path, including old already-open pages.
create function public.cloud_publish_scope(p_session_id text,p_group_id text,p_group_revision bigint,p_shared_revision bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.autoschedule_accounts%rowtype; rev bigint; ver bigint;
begin
 perform public.cloud_require_editor_session(p_session_id); a:=public.cloud_require_account();
 if not a.can_write then raise exception 'WRITE_FORBIDDEN' using errcode='42501'; end if;
 if p_group_id is null or p_group_id not in ('A','B') or (not a.is_admin and a.group_id<>p_group_id) then
   raise exception 'GROUP_FORBIDDEN' using errcode='42501'; end if;
 select revision into rev from public.autoschedule_scope_revisions where scope='shared' for share;
 if p_shared_revision is distinct from rev then raise exception 'WORKSPACE_CONFLICT'; end if;
 select revision into rev from public.autoschedule_scope_revisions where scope=p_group_id for share;
 if p_group_revision is distinct from rev then raise exception 'WORKSPACE_CONFLICT'; end if;
 select version into ver from public.autoschedule_workspace where singleton for update;
 return public.cloud_publish_schedule_locked(ver,p_group_id,p_session_id);
end $$;
revoke all on function public.cloud_publish_scope(text,text,bigint,bigint) from public,anon,authenticated;
grant execute on function public.cloud_publish_scope(text,text,bigint,bigint) to authenticated;

revoke all on function public.cloud_load_workspace(), public.cloud_save_workspace(bigint,jsonb),
 public.cloud_save_workspace_locked(bigint,jsonb,text),public.cloud_restore_workspace_version(bigint,bigint),
 public.cloud_restore_workspace_version_locked(bigint,bigint,text), public.cloud_publish_schedule(bigint,text),
 public.cloud_publish_schedule_locked(bigint,text,text) from public,anon,authenticated;
-- Existing audit/version readers call the updated central administrator check.
-- Public links are now authorization-scoped, never a cross-group bypass.
create or replace function public.cloud_read_publication(p_token uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.autoschedule_accounts%rowtype; p public.autoschedule_publications%rowtype;
begin
 a:=public.cloud_require_account(); select * into p from public.autoschedule_publications where token=p_token;
 if not found then return null; end if;
 if not a.is_admin and a.group_id<>p.group_id then raise exception 'GROUP_FORBIDDEN' using errcode='42501'; end if;
 return p.snapshot;
end $$;
revoke all on function public.cloud_read_publication(uuid) from public,anon,authenticated;
grant execute on function public.cloud_read_publication(uuid) to authenticated;

-- All helpers private. Only narrow checked RPCs are client-callable.
revoke all on function public.cloud_account_json(public.autoschedule_accounts),public.cloud_account_status(),
 public.cloud_require_account(),public.cloud_apply_account(text,text),public.cloud_list_accounts(text),
 public.cloud_manage_account(text,uuid,text,boolean,text),public.cloud_online_accounts(text),
 public.cloud_load_scopes(text),public.cloud_save_scopes(text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.cloud_account_status(),public.cloud_apply_account(text,text),
 public.cloud_list_accounts(text),public.cloud_manage_account(text,uuid,text,boolean,text),public.cloud_online_accounts(text),
 public.cloud_load_scopes(text),public.cloud_save_scopes(text,bigint,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
