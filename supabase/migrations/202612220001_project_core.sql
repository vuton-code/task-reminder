-- Apply after the authentication foundation. No data import or public table writes.
begin;
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100 and name = btrim(name) and name ~ '[^[:space:]]'),
  owner_id uuid not null references public.profiles(id),
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now()
);
create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  role text not null default 'member' check (role in ('member','manager')),
  can_invite boolean not null default false,
  can_assign boolean not null default false,
  joined_at timestamptz not null default now(),
  left_at timestamptz check (left_at >= joined_at),
  version bigint not null default 1 check (version > 0),
  active_user_id uuid generated always as (case when left_at is null then user_id end) stored,
  unique(project_id,active_user_id),
  unique(project_id,id),
  check (role='manager' or not (can_invite or can_assign))
);
create index memberships_active_by_user on public.memberships(user_id,project_id) where left_at is null;
create index projects_by_owner on public.projects(owner_id);
-- Owner is derived from one non-null pointer. At commit it must reference an active member here.
alter table public.projects add constraint owner_is_active
  foreign key (id,owner_id) references public.memberships(project_id,active_user_id)
  deferrable initially deferred;

create table private.mutation_receipts (
  actor uuid not null references public.profiles(id) on delete cascade,
  operation text not null,
  request_id uuid not null,
  payload_hash bytea not null,
  result_id uuid not null,
  created_at timestamptz not null default now(),
  primary key(actor,operation,request_id)
);
alter table public.projects enable row level security;
alter table public.memberships enable row level security;
alter table private.mutation_receipts enable row level security;
revoke all on public.projects, public.memberships, private.mutation_receipts from public,anon,authenticated;
-- RPC-only reads keep Auth UUIDs, historical memberships and receipts out of client responses.
create function public.list_projects()
returns table(id uuid,name text,role text,can_invite boolean,can_assign boolean,version bigint,created_at timestamptz)
language sql stable security definer set search_path='' as $$
  select p.id,p.name,case when p.owner_id=m.user_id then 'owner' else m.role end,
    p.owner_id=m.user_id or m.can_invite,p.owner_id=m.user_id or m.can_assign,p.version,p.created_at
  from public.memberships m join public.projects p on p.id=m.project_id
  where m.user_id=(select private.verified_actor()) and m.left_at is null
  order by p.created_at,p.id;
$$;

create function public.list_members(p_project_id uuid)
returns table(membership_id uuid,display_name text,role text,can_invite boolean,can_assign boolean,version bigint)
language sql stable security definer set search_path='' as $$
  select m.id,f.display_name,case when p.owner_id=m.user_id then 'owner' else m.role end,
    p.owner_id=m.user_id or m.can_invite,p.owner_id=m.user_id or m.can_assign,m.version
  from public.memberships viewer
  join public.projects p on p.id=viewer.project_id
  join public.memberships m on m.project_id=p.id
  join public.profiles f on f.id=m.user_id
  where p.id=p_project_id and viewer.user_id=(select private.verified_actor())
    and viewer.left_at is null and m.left_at is null
  order by m.joined_at,m.id;
$$;

create function public.create_project(p_name text,p_request_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  uid uuid := private.verified_actor();
  title text := btrim(p_name);
  fingerprint bytea;
  project uuid;
  receipt private.mutation_receipts%rowtype;
begin
  if uid is null or not exists(select 1 from public.profiles where id=uid) then
    raise insufficient_privilege using message='Sign in required';
  end if;
  if title is null or char_length(title) not between 1 and 100 or title !~ '[^[:space:]]' or p_request_id is null then
    raise invalid_parameter_value using message='A project name and request ID are required';
  end if;
  fingerprint := sha256(convert_to(title,'UTF8'));
  insert into private.mutation_receipts(actor,operation,request_id,payload_hash,result_id)
    values(uid,'create_project',p_request_id,fingerprint,gen_random_uuid())
    on conflict do nothing returning result_id into project;
  if project is null then
    select * into strict receipt from private.mutation_receipts r
      where r.actor=uid and r.operation='create_project' and r.request_id=p_request_id;
    if receipt.payload_hash <> fingerprint then
      raise invalid_parameter_value using message='Request ID already used for another name';
    end if;
    if not exists(select 1 from public.memberships m where m.project_id=receipt.result_id
                  and m.user_id=uid and m.left_at is null) then
      raise insufficient_privilege using message='Project unavailable';
    end if;
    return receipt.result_id;
  end if;
  insert into public.projects(id,name,owner_id) values(project,title,uid);
  insert into public.memberships(project_id,user_id) values(project,uid);
  return project;
end;
$$;
revoke all on function public.create_project(text,uuid),public.list_projects(),public.list_members(uuid)
  from public,anon,authenticated;
grant execute on function public.create_project(text,uuid),public.list_projects(),public.list_members(uuid)
  to authenticated;
commit;
