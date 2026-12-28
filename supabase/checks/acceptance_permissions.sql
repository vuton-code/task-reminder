-- Read-only inventory for the personal pilot after the invitation acceptance migration.
-- Non-extension objects in public and private must match the reviewed surface.
with expected_tables(schema_name,table_name) as (values
 ('public','profiles'),('public','projects'),('public','memberships'),('public','groups'),
 ('public','group_memberships'),('public','tasks'),('private','revoked_sessions'),
 ('private','mutation_receipts'),('private','invitations')
), relations as (
 select c.*,n.nspname as schema_name from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','private') and c.relkind in ('r','p','f','v','m','S')
 and not exists(select from pg_depend d where d.classid='pg_class'::regclass
   and d.objid=c.oid and d.deptype='e')
), clients(client) as (values ('anon'::name),('authenticated'::name)),
expected_functions(signature,exposed) as (values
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
), checks(label,ok) as (
 select 'Client roles and schema access',count(*)=2 and bool_and(
   not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole
   and not has_schema_privilege(client,'public','CREATE')
   and not has_schema_privilege(client,'private','CREATE')
   and has_schema_privilege(client,'public','USAGE')
   and has_schema_privilege(client,'private','USAGE')=(client='authenticated'))
 from clients join pg_roles r on r.rolname=client
 union all
 select 'Only reviewed tables, all with RLS',count(*)=9 and bool_and(
   t.table_name is not null and c.oid is not null and c.relkind='r' and c.relrowsecurity)
 from expected_tables t full join (select * from relations where relkind in ('r','p','f')) c
 on c.schema_name=t.schema_name and c.relname=t.table_name
 union all
 select 'No unreviewed views or sequences',not exists(
   select from relations where relkind in ('v','m','S'))
 union all
 select 'Only self-profile policy',count(*)=1 and bool_and(
   c.oid='public.profiles'::regclass and p.polname='profile_read_self' and p.polcmd='r'
   and p.polroles=array['authenticated'::regrole::oid]
   and coalesce(regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]','','g') in
     ('(id=(SELECTprivate.verified_actor()ASverified_actor))','(id=(SELECTprivate.verified_actor()))'),false))
 from pg_policy p join relations c on c.oid=p.polrelid
 union all
 select 'Table and column grants',bool_and(
   has_table_privilege(client,oid,'SELECT')=(client='authenticated' and oid='public.profiles'::regclass)
   and has_any_column_privilege(client,oid,'SELECT')=(client='authenticated' and oid='public.profiles'::regclass)
   and not has_table_privilege(client,oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,SELECT WITH GRANT OPTION')
   and not has_any_column_privilege(client,oid,'INSERT,UPDATE,REFERENCES,SELECT WITH GRANT OPTION'))
 from clients cross join relations where relkind in ('r','p','f')
 union all
 select 'Exact routine signatures and execution grants',count(*)=34 and bool_and(
   p.oid is not null and e.signature is not null and p.prosecdef=e.exposed
   and p.proconfig is not distinct from array['search_path=""']
   and has_function_privilege('anon',p.oid,'EXECUTE')=(e.signature='public.preview_invitation(text)')
   and not has_function_privilege('anon',p.oid,'EXECUTE WITH GRANT OPTION')
   and not exists (select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        where a.grantee=0 and a.privilege_type='EXECUTE')
   and has_function_privilege('authenticated',p.oid,'EXECUTE')=e.exposed
   and not has_function_privilege('authenticated',p.oid,'EXECUTE WITH GRANT OPTION'))
 from expected_functions e full join routines p on p.oid=to_regprocedure(e.signature)
 union all
 select 'No pilot tables in Realtime',not exists(
   select from pg_publication_tables pub join expected_tables t
     on t.schema_name=pub.schemaname and t.table_name=pub.tablename
   where pub.pubname='supabase_realtime')
)
select label,coalesce(ok,false) as passed from checks order by label;
