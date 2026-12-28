-- Apply after membership_operations. Never deletes an existing project during migration.
begin;
-- Invitation storage is private. Token generation and acceptance are separate workflows.
create table private.invitations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  inviter_id uuid not null,
  recipient_email text not null check (recipient_email=lower(btrim(recipient_email)) and recipient_email<>''),
  token_digest bytea not null unique check (octet_length(token_digest)=32),
  encrypted_token bytea not null check (octet_length(encrypted_token)>0),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '168 hours',
  status text not null default 'pending' check (status in ('pending','accepted','cancelled')),
  accepted_membership_id uuid,
  version bigint not null default 1 check(version>0),
  check (expires_at=created_at+interval '168 hours'),
  check ((status='accepted')=(accepted_membership_id is not null)),
  foreign key(project_id,inviter_id) references public.memberships(project_id,id),
  foreign key(project_id,accepted_membership_id) references public.memberships(project_id,id)
);
create index invitations_by_project on private.invitations(project_id,status,expires_at);
alter table private.invitations enable row level security;
revoke all on private.invitations from public,anon,authenticated;

create function public.list_groups(p_project_id uuid,p_membership_id uuid default null)
returns table(id uuid,name text,version bigint,membership_ids uuid[])
language sql stable security definer set search_path='' as $$
  select g.id,g.name,g.version,
    coalesce(array_agg(link.membership_id order by link.membership_id)
      filter(where link.membership_id is not null),'{}'::uuid[])
  from public.groups g
  left join public.group_memberships link on link.group_id=g.id
  where g.project_id=p_project_id and exists (
    select 1 from public.memberships viewer where viewer.project_id=g.project_id
      and viewer.active_user_id=(select private.verified_actor()))
  group by g.id
  having p_membership_id is null or bool_or(link.membership_id=p_membership_id)
  order by lower(g.name),g.id;
$$;

-- One transaction replaces the name and complete roster. Reject stale snapshots
-- before applying either part, including snapshots taken before a member left.
create function private.edit_group(
  op text,pid uuid,gid uuid,title text,roster uuid[],expected_project bigint,
  expected_group bigint,request_key uuid
) returns uuid language plpgsql security invoker set search_path='' as $$
declare
  uid uuid := private.verified_actor();
  project public.projects%rowtype;
  current_group public.groups%rowtype;
  receipt private.mutation_receipts%rowtype;
  fingerprint bytea;
  result_id uuid;
begin
  if uid is null then raise insufficient_privilege; end if;
  select * into project from public.projects where id=pid for update;
  if not found or project.owner_id<>uid then raise insufficient_privilege; end if;
  if request_key is null then raise invalid_parameter_value; end if;
  fingerprint := sha256(convert_to(jsonb_build_array(pid,gid,title,roster,expected_project,expected_group)::text,'UTF8'));
  select * into receipt from private.mutation_receipts r
    where r.actor=uid and r.operation=op and r.request_id=request_key;
  if found then
    if receipt.payload_hash<>fingerprint then raise invalid_parameter_value using message='Request ID already used'; end if;
    if op<>'delete_group' and not exists(select 1 from public.groups where id=receipt.result_id and project_id=pid)
      then raise insufficient_privilege; end if;
    return receipt.result_id;
  end if;
  if op<>'create_group' then
    select * into current_group from public.groups where id=gid and project_id=pid for update;
    if not found then raise insufficient_privilege; end if;
  end if;
  if project.version is distinct from expected_project or
     (op<>'create_group' and current_group.version is distinct from expected_group) then
    raise exception using errcode='PT409',message='Refresh the project before changing this group.';
  end if;
  if op='delete_group' then
    delete from public.groups where id=gid and project_id=pid;
    result_id := gid;
  else
    title := btrim(title);
    if title is null or char_length(title) not between 1 and 80 or title !~ '[^[:space:]]' or
       roster is null or cardinality(roster)<>(select count(*) from public.memberships m
         where m.project_id=pid and m.active_id=any(roster)) then
      raise invalid_parameter_value using message='Use a valid name and distinct current project members.';
    end if;
    if op='create_group' then
      insert into public.groups(project_id,name) values(pid,title) returning id into result_id;
    elsif op='update_group' then
      update public.groups set name=title,version=version+1 where id=gid and project_id=pid;
      delete from public.group_memberships where group_id=gid and not (membership_id=any(roster));
      result_id := gid;
    else raise invalid_parameter_value;
    end if;
    insert into public.group_memberships(project_id,group_id,membership_id)
      select pid,result_id,unnest(roster) on conflict do nothing;
  end if;
  update public.projects set version=version+1 where id=pid;
  insert into private.mutation_receipts(actor,operation,request_id,payload_hash,result_id)
    values(uid,op,request_key,fingerprint,result_id);
  return result_id;
end;
$$;
revoke all on function private.edit_group(text,uuid,uuid,text,uuid[],bigint,bigint,uuid) from public,anon,authenticated;

create function public.create_group(p_project_id uuid,p_name text,p_membership_ids uuid[],
  p_project_version bigint,p_request_id uuid)
returns uuid language sql security definer set search_path='' as $$
  select private.edit_group('create_group',p_project_id,null,p_name,p_membership_ids,p_project_version,null,p_request_id);
$$;
create function public.update_group(p_project_id uuid,p_group_id uuid,p_name text,p_membership_ids uuid[],
  p_project_version bigint,p_group_version bigint,p_request_id uuid)
returns uuid language sql security definer set search_path='' as $$
  select private.edit_group('update_group',p_project_id,p_group_id,p_name,p_membership_ids,p_project_version,p_group_version,p_request_id);
$$;
create function public.delete_group(p_project_id uuid,p_group_id uuid,p_project_version bigint,
  p_group_version bigint,p_request_id uuid)
returns uuid language sql security definer set search_path='' as $$
  select private.edit_group('delete_group',p_project_id,p_group_id,null,null,p_project_version,p_group_version,p_request_id);
$$;

create function public.delete_project(p_project_id uuid,p_confirmation text,p_project_version bigint,p_request_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  uid uuid := private.verified_actor();
  project public.projects%rowtype;
  fingerprint bytea;
  prior bytea;
begin
  if uid is null then raise insufficient_privilege; end if;
  if p_request_id is null then raise invalid_parameter_value; end if;
  select * into project from public.projects where id=p_project_id for update;
  fingerprint := sha256(convert_to(jsonb_build_array(p_project_id,p_confirmation,p_project_version)::text,'UTF8'));
  -- A lost response can be retried after deletion. Never act on a different project.
  select payload_hash into prior from private.mutation_receipts
    where actor=uid and operation='delete_project' and request_id=p_request_id;
  if found then
    if prior<>fingerprint then raise invalid_parameter_value using message='Request ID already used'; end if;
    return;
  end if;
  if project.id is null or project.owner_id<>uid then raise insufficient_privilege; end if;
  if project.version is distinct from p_project_version then
    raise exception using errcode='PT409',message='Refresh the project before deleting it.';
  end if;
  if project.name collate "C" is distinct from p_confirmation collate "C" then
    raise invalid_parameter_value using message='Enter the exact project name.';
  end if;
  insert into private.mutation_receipts(actor,operation,request_id,payload_hash,result_id)
    values(uid,'delete_project',p_request_id,fingerprint,p_project_id);
  -- Project foreign keys cascade to tasks, invitations, groups, group links and memberships.
  -- Receipts survive as replay protection. Accounts and other projects are independent.
  delete from public.projects where id=p_project_id;
end;
$$;

revoke all on function public.list_groups(uuid,uuid),
  public.create_group(uuid,text,uuid[],bigint,uuid),
  public.update_group(uuid,uuid,text,uuid[],bigint,bigint,uuid),
  public.delete_group(uuid,uuid,bigint,bigint,uuid),
  public.delete_project(uuid,text,bigint,uuid) from public,anon,authenticated;
grant execute on function public.list_groups(uuid,uuid),
  public.create_group(uuid,text,uuid[],bigint,uuid),
  public.update_group(uuid,uuid,text,uuid[],bigint,bigint,uuid),
  public.delete_group(uuid,uuid,bigint,bigint,uuid),
  public.delete_project(uuid,text,bigint,uuid) to authenticated;
commit;
