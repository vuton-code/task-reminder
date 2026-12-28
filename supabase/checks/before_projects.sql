-- Read-only. Run in the pilot SQL Editor BEFORE the three project migrations.
select
  to_regclass('public.profiles') is not null
    and to_regclass('private.revoked_sessions') is not null
    and to_regprocedure('private.verified_actor()') is not null
    and to_regprocedure('public.bootstrap_profile()') is not null as auth_ready,
  not exists (
    select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where (n.nspname='public' and c.relname in ('projects','memberships','groups','group_memberships','tasks'))
       or (n.nspname='private' and c.relname in ('mutation_receipts','invitations'))
  ) as project_tables_clear,
  not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and p.proname in (
      'create_project','list_projects','list_members','change_member_role','remove_member',
      'leave_project','transfer_ownership','require_manager_permission','edit_membership',
      'list_groups','create_group','update_group','delete_group','edit_group','delete_project')
  ) as project_functions_clear,
  not has_schema_privilege('anon','public','create')
    and not has_schema_privilege('authenticated','public','create')
    and not has_schema_privilege('anon','private','usage')
    and not has_schema_privilege('authenticated','private','create') as schema_locked;
