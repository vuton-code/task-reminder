-- Apply after project_core. Ownership derives exclusively from projects.owner_id.
begin;
-- Only active membership IDs can be referenced by groups and assignments.
alter table public.memberships add column active_id uuid
  generated always as (case when left_at is null then id end) stored,
  add unique(project_id,active_id);
create table public.groups (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null check (name=btrim(name) and char_length(name) between 1 and 80 and name ~ '[^[:space:]]'),
  version bigint not null default 1 check(version>0),
  created_at timestamptz not null default now(),
  unique(project_id,id)
);
create unique index groups_scoped_name on public.groups(project_id,lower(name));
create table public.group_memberships (
  project_id uuid not null,
  group_id uuid not null,
  membership_id uuid not null,
  created_at timestamptz not null default now(),
  primary key(group_id,membership_id),
  foreign key(project_id,group_id) references public.groups(project_id,id) on delete cascade,
  foreign key(project_id,membership_id) references public.memberships(project_id,active_id) on delete cascade
);
create index group_members_by_member on public.group_memberships(project_id,membership_id);
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null check(title=btrim(title) and char_length(title) between 1 and 200 and title ~ '[^[:space:]]'),
  description text not null default '' check(char_length(description)<=10000),
  assignee_id uuid,
  assigned_at timestamptz,
  status text not null default 'open' check(status in ('open','completed')),
  reminder_at timestamptz,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  version bigint not null default 1 check(version>0),
  schedule_generation bigint not null default 1 check(schedule_generation>0),
  assignment_generation bigint not null default 1 check(assignment_generation>0),
  check((assignee_id is null)=(assigned_at is null)),
  foreign key(project_id,assignee_id) references public.memberships(project_id,active_id)
);
create index tasks_by_status on public.tasks(project_id,status);
create index tasks_by_assignee on public.tasks(assignee_id,reminder_at);
alter table public.groups enable row level security;
alter table public.group_memberships enable row level security;
alter table public.tasks enable row level security;
revoke all on public.groups,public.group_memberships,public.tasks from public,anon,authenticated;

-- Internal guard for invitation and assignment mutations. Call after locking the project.
create function private.require_manager_permission(p_project_id uuid,p_action text)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if not exists (
    select 1 from public.projects p join public.memberships m on m.project_id=p.id
    where p.id=p_project_id and m.user_id=private.verified_actor() and m.left_at is null
      and p_action in ('invite','assign') and (p.owner_id=m.user_id or
        (m.role='manager' and case p_action when 'invite' then m.can_invite else m.can_assign end))
  ) then raise insufficient_privilege using message='Permission required'; end if;
end;
$$;
revoke all on function private.require_manager_permission(uuid,text) from public,anon,authenticated;

-- All wrappers use this single lock order and request ledger. A replay can only
-- acknowledge a prior success, never re-apply an old privilege or revive a membership.
create function private.edit_membership(
  op text, pid uuid, target uuid, expected_project bigint, expected_member bigint,
  request_key uuid, new_role text default null, invite boolean default false, assign boolean default false
) returns void language plpgsql security invoker set search_path='' as $$
declare
  actor_id uuid := private.verified_actor();
  project public.projects%rowtype;
  member public.memberships%rowtype;
  digest bytea;
  prior bytea;
begin
  if actor_id is null then raise insufficient_privilege; end if;
  if request_key is null then raise invalid_parameter_value using message='Request ID required'; end if;
  select * into project from public.projects where id=pid for update;
  if not found then raise insufficient_privilege; end if;
  digest := sha256(convert_to(jsonb_build_array(pid,target,expected_project,expected_member,new_role,invite,assign)::text,'UTF8'));
  select payload_hash into prior from private.mutation_receipts
    where actor=actor_id and operation=op and request_id=request_key;
  if found then
    if digest<>prior then raise invalid_parameter_value using message='Request ID already used'; end if;
    return;
  end if;
  if op='leave_project' then
    if project.owner_id=actor_id then
      raise insufficient_privilege using message='Transfer ownership before leaving';
    end if;
    select * into member from public.memberships
      where project_id=pid and user_id=actor_id and left_at is null for update;
  else
    if project.owner_id<>actor_id then raise insufficient_privilege; end if;
    select * into member from public.memberships
      where project_id=pid and id=target and left_at is null for update;
  end if;
  if member.id is null or member.user_id=project.owner_id then raise insufficient_privilege; end if;
  if project.version is distinct from expected_project or
     (op<>'leave_project' and member.version is distinct from expected_member) then
    raise exception using errcode='PT409',message='Membership changed. Refresh the project and try again.';
  end if;

  case op
    when 'change_member_role' then
      if new_role is null or new_role not in ('member','manager') or invite is null or assign is null
         or (new_role='member' and (invite or assign)) then
        raise invalid_parameter_value using message='Invalid role or permissions';
      end if;
      update public.memberships set role=new_role,can_invite=invite,can_assign=assign,version=version+1
        where id=member.id;
    when 'transfer_ownership' then
      if member.role<>'manager' then raise insufficient_privilege using message='Select an active manager'; end if;
      update public.memberships set role='manager',can_invite=true,can_assign=true,version=version+1
        where project_id=pid and active_user_id=actor_id;
      update public.memberships set role='member',can_invite=false,can_assign=false,version=version+1
        where id=member.id;
      project.owner_id := member.user_id;
    when 'remove_member','leave_project' then
      delete from public.group_memberships where project_id=pid and membership_id=member.id;
      update public.tasks set assignee_id=null,assigned_at=null,version=version+1,
        assignment_generation=assignment_generation+1 where project_id=pid and assignee_id=member.id;
      update public.memberships set left_at=clock_timestamp(),role='member',can_invite=false,can_assign=false,
        version=version+1 where id=member.id;
    else raise invalid_parameter_value;
  end case;
  update public.projects set owner_id=project.owner_id,version=version+1 where id=pid;
  insert into private.mutation_receipts(actor,operation,request_id,payload_hash,result_id)
    values(actor_id,op,request_key,digest,member.id);
end;
$$;
revoke all on function private.edit_membership(text,uuid,uuid,bigint,bigint,uuid,text,boolean,boolean)
  from public,anon,authenticated;

create function public.change_member_role(p_project_id uuid, p_membership_id uuid, p_project_version bigint, p_member_version bigint, p_request_id uuid, p_role text, p_can_invite boolean, p_can_assign boolean)
returns void language sql security definer set search_path='' as $$
  select private.edit_membership('change_member_role',p_project_id,p_membership_id,p_project_version,
    p_member_version,p_request_id,p_role,p_can_invite,p_can_assign);
$$;
revoke all on function public.change_member_role(uuid,uuid,bigint,bigint,uuid,text,boolean,boolean) from public,anon,authenticated;
grant execute on function public.change_member_role(uuid,uuid,bigint,bigint,uuid,text,boolean,boolean) to authenticated;

create function public.transfer_ownership(p_project_id uuid, p_membership_id uuid, p_project_version bigint, p_member_version bigint, p_request_id uuid)
returns void language sql security definer set search_path='' as $$
  select private.edit_membership('transfer_ownership',p_project_id,p_membership_id,p_project_version,
    p_member_version,p_request_id);
$$;
revoke all on function public.transfer_ownership(uuid,uuid,bigint,bigint,uuid) from public,anon,authenticated;
grant execute on function public.transfer_ownership(uuid,uuid,bigint,bigint,uuid) to authenticated;

create function public.remove_member(p_project_id uuid, p_membership_id uuid, p_project_version bigint, p_member_version bigint, p_request_id uuid)
returns void language sql security definer set search_path='' as $$
  select private.edit_membership('remove_member',p_project_id,p_membership_id,p_project_version,
    p_member_version,p_request_id);
$$;
revoke all on function public.remove_member(uuid,uuid,bigint,bigint,uuid) from public,anon,authenticated;
grant execute on function public.remove_member(uuid,uuid,bigint,bigint,uuid) to authenticated;

create function public.leave_project(p_project_id uuid, p_project_version bigint, p_request_id uuid)
returns void language sql security definer set search_path='' as $$
  select private.edit_membership('leave_project',p_project_id,null,p_project_version,
    null,p_request_id);
$$;
revoke all on function public.leave_project(uuid,bigint,uuid) from public,anon,authenticated;
grant execute on function public.leave_project(uuid,bigint,uuid) to authenticated;
commit;
