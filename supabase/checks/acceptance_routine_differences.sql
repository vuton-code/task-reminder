-- Read only. Only show signatures and reasons for review.
with expected_functions(signature,exposed) as (values
 ('public.bootstrap_profile()',true),('public.update_preferences(text,text)',true),
 ('public.end_current_session()',true),('private.verified_actor()',true),
 ('public.create_project(text,uuid)',true),('public.list_projects()',true),
 ('public.list_members(uuid)',true),
 ('public.get_due_reminders(timestamp with time zone,uuid,integer)',true),
 ('public.preview_invitation(text)',true),('public.accept_invitation(text)',true),('public.cancel_invitation(uuid,uuid)',true),
 ('public.create_invitation(uuid,text,uuid)',true),('public.get_invitation_draft(uuid,uuid)',true),
 ('private.invitation_key()',false),('private.issue_invitation(uuid,text)',false),
 ('private.invitation_id(text)',false),('private.draft_token(uuid)',false),
 ('private.require_manager_permission(uuid,text)',false),
 ('private.edit_membership(text,uuid,uuid,bigint,bigint,uuid,text,boolean,boolean)',false),
 ('public.change_member_role(uuid,uuid,bigint,bigint,uuid,text,boolean,boolean)',true),
 ('public.transfer_ownership(uuid,uuid,bigint,bigint,uuid)',true),
 ('public.remove_member(uuid,uuid,bigint,bigint,uuid)',true),
 ('public.leave_project(uuid,bigint,uuid)',true),
 ('private.edit_group(text,uuid,uuid,text,uuid[],bigint,bigint,uuid)',false),
 ('public.list_groups(uuid,uuid)',true),('public.create_group(uuid,text,uuid[],bigint,uuid)',true),
 ('public.update_group(uuid,uuid,text,uuid[],bigint,bigint,uuid)',true),
 ('public.delete_group(uuid,uuid,bigint,bigint,uuid)',true),
 ('public.delete_project(uuid,text,bigint,uuid)',true),
 ('private.write_task(text,uuid,uuid,bigint,bigint,uuid,uuid,text,text,timestamptz)',false),
 ('public.list_tasks(uuid)',true),
 ('public.save_task(uuid,uuid,bigint,bigint,uuid,uuid,text,text,timestamptz)',true),
 ('public.assign_task(uuid,uuid,bigint,bigint,uuid,uuid)',true),
 ('public.complete_task(uuid,uuid,bigint,bigint,uuid)',true)
), routines as (
 select p.* from pg_proc p join pg_namespace n on p.pronamespace=n.oid
 where n.nspname in ('public','private') and not exists(
   select from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
 -- Supabase's table-creation event hook is not a client RPC. Match its
 -- exact identity and registration, never exempt ordinary functions by name.
 and not exists (
   select from pg_event_trigger e
   where e.evtfoid=p.oid and e.evtname='ensure_rls' and e.evtevent='ddl_command_end'
     and e.evtenabled='O' and e.evtowner=p.proowner
     and e.evttags @> array['CREATE TABLE']::text[]
     and e.evttags <@ array['CREATE TABLE','CREATE TABLE AS','SELECT INTO']::text[]
     and n.nspname='public' and p.proname='rls_auto_enable' and p.pronargs=0
     and p.prokind='f' and p.prorettype='event_trigger'::regtype and p.prosecdef
     and pg_get_userbyid(p.proowner)='postgres'
     -- Only for this event hook. Hosted configuration and documented example
     -- differ in temporary relation lookup order. Application RPCs still require an empty path.
     and p.proconfig in (array['search_path=pg_catalog'],array['search_path=pg_catalog, pg_temp'])
 )
), findings as (
 select coalesce(e.signature,format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))) as routine,
 concat_ws(', ',
  case when p.oid is null then 'missing expected signature' end,
  case when e.signature is null then 'unexpected signature' end,
  case when p.prosecdef<>e.exposed then 'security mode mismatch' end,
  case when p.oid is not null and p.proconfig is distinct from array['search_path=""']
       then 'function settings mismatch' end,
  case when has_function_privilege('anon',p.oid,'EXECUTE') is distinct from
    (e.signature='public.preview_invitation(text)') then 'incorrect anonymous execution' end,
  case when has_function_privilege('anon',p.oid,'EXECUTE WITH GRANT OPTION') then 'anonymous grant option' end,
  case when exists (select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        where a.grantee=0 and a.privilege_type='EXECUTE') then 'PUBLIC execution allowed' end,
  case when has_function_privilege('authenticated',p.oid,'EXECUTE') and not coalesce(e.exposed,false)
       then 'unexpected signed-in execution' end,
  case when e.exposed and not has_function_privilege('authenticated',p.oid,'EXECUTE')
       then 'missing signed-in execution' end,
  case when has_function_privilege('authenticated',p.oid,'EXECUTE WITH GRANT OPTION')
       then 'signed-in role can delegate execution' end
 ) as issue
 from expected_functions e full join routines p on p.oid=to_regprocedure(e.signature)
 left join pg_namespace n on n.oid=p.pronamespace
)
select routine,issue from findings where issue<>'' order by routine;
