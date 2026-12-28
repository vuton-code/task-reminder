-- Phase 4: scoped task operations. Apply after groups_and_project_deletion.
begin;

create function public.list_tasks(p_project_id uuid)
returns table(id uuid,title text,description text,assignee_id uuid,status text,
  reminder_at timestamptz,creator_name text,created_at timestamptz,assigned_at timestamptz,
  version bigint,can_edit boolean)
language sql stable security definer set search_path='' as $$
  select t.id,t.title,t.description,t.assignee_id,t.status,t.reminder_at,c.display_name,
    t.created_at,t.assigned_at,t.version,
    t.status='open' and (m.id is not distinct from t.assignee_id or p.owner_id=m.user_id
      or (m.role='manager' and m.can_assign))
  from public.projects p join public.memberships m on m.project_id=p.id
  join public.tasks t on t.project_id=p.id join public.profiles c on c.id=t.created_by
  where p.id=p_project_id and m.active_user_id=(select private.verified_actor())
  order by t.created_at desc,t.id
$$;

create function private.write_task(op text,pid uuid,tid uuid,expected_project bigint,
  expected_task bigint,request_key uuid,recipient uuid,title_input text,details text,due timestamptz)
returns uuid language plpgsql security invoker set search_path='' as $$
declare
  actor uuid := private.verified_actor();
  project public.projects%rowtype;
  viewer public.memberships%rowtype;
  item public.tasks%rowtype;
  receipt private.mutation_receipts%rowtype;
  fingerprint bytea;
  creating boolean := op='save_task' and tid is null;
  result uuid;
begin
  if actor is null then raise insufficient_privilege; end if;
  select * into project from public.projects where id=pid for update;
  if not found then raise insufficient_privilege; end if;
  select * into viewer from public.memberships where project_id=pid and active_user_id=actor;
  if not found then raise insufficient_privilege; end if;
  -- On creation, null means self. Never infer identity from a display name.
  if creating and recipient is null then recipient := viewer.id; end if;
  if not creating then
    select * into item from public.tasks where project_id=pid and id=tid for update;
    if not found then raise insufficient_privilege; end if;
  end if;
  -- Recheck current authority even for a repeated request.
  if (not creating and item.assignee_id is distinct from viewer.id)
     or op='assign_task' or (creating and recipient is distinct from viewer.id) then
    perform private.require_manager_permission(pid,'assign');
  end if;
  if request_key is null or op not in ('save_task','assign_task','complete_task') then
    raise invalid_parameter_value;
  end if;
  if creating or op='assign_task' then
    if not exists(select from public.memberships where project_id=pid and active_id=recipient)
      then raise insufficient_privilege; end if;
  end if;
  fingerprint := sha256(convert_to(jsonb_build_array(pid,tid,expected_project,expected_task,
    recipient,title_input,details,extract(epoch from due))::text,'UTF8'));
  select * into receipt from private.mutation_receipts r
    where r.actor=viewer.user_id and r.operation=op and r.request_id=request_key;
  if found then
    if receipt.payload_hash<>fingerprint then raise invalid_parameter_value using message='Request ID already used'; end if;
    if not exists(select from public.tasks t where t.project_id=pid and t.id=receipt.result_id)
      then raise insufficient_privilege; end if;
    return receipt.result_id;
  end if;
  if project.version is distinct from expected_project or item.version is distinct from expected_task
     or (not creating and item.status<>'open') then
    raise exception using errcode='PT409',message='Refresh the project and task before saving.';
  end if;
  if op='save_task' and (title_input is null or length(btrim(title_input)) not between 1 and 200
     or title_input !~ '[^[:space:]]' or length(details)>10000 or not isfinite(due)
     or (not creating and recipient is not null)) then
    raise invalid_parameter_value using message='Check the title, description and reminder. Use assign_task to reassign.';
  end if;
  result := tid;
  if creating then
    insert into public.tasks(project_id,title,description,assignee_id,assigned_at,reminder_at,created_by)
    values(pid,btrim(title_input),coalesce(details,''),recipient,now(),due,actor) returning id into result;
  elsif op='save_task' then
    update public.tasks set title=btrim(title_input),description=coalesce(details,''),
      schedule_generation=schedule_generation+(reminder_at is distinct from due)::int,
      reminder_at=due,version=version+1 where id=tid;
  elsif op='assign_task' then
    if item.assignee_id=recipient then raise invalid_parameter_value; end if;
    update public.tasks set assignee_id=recipient,assigned_at=now(),
      assignment_generation=assignment_generation+1,version=version+1 where id=tid;
  else
    update public.tasks set status='completed',schedule_generation=schedule_generation+1,
      version=version+1 where id=tid;
  end if;
  update public.projects set version=version+1 where id=pid;
  insert into private.mutation_receipts(actor,operation,request_id,payload_hash,result_id)
    values(viewer.user_id,op,request_key,fingerprint,result);
  return result;
end;
$$;

create function public.save_task(p_project_id uuid,p_task_id uuid,p_project_version bigint,
  p_task_version bigint,p_request_id uuid,p_assignee_id uuid,p_title text,p_description text,p_reminder_at timestamptz)
returns uuid language sql security definer set search_path='' as $$
  select private.write_task('save_task',$1,$2,$3,$4,$5,$6,$7,$8,$9)
$$;
create function public.assign_task(p_project_id uuid,p_task_id uuid,p_project_version bigint,
  p_task_version bigint,p_request_id uuid,p_assignee_id uuid)
returns uuid language sql security definer set search_path='' as $$
  select private.write_task('assign_task',$1,$2,$3,$4,$5,$6,null,null,null)
$$;
create function public.complete_task(p_project_id uuid,p_task_id uuid,p_project_version bigint,
  p_task_version bigint,p_request_id uuid)
returns uuid language sql security definer set search_path='' as $$
  select private.write_task('complete_task',$1,$2,$3,$4,$5,null,null,null,null)
$$;

revoke all on function private.write_task(text,uuid,uuid,bigint,bigint,uuid,uuid,text,text,timestamptz)
  from public,anon,authenticated;
revoke all on function public.list_tasks(uuid),
  public.save_task(uuid,uuid,bigint,bigint,uuid,uuid,text,text,timestamptz),
  public.assign_task(uuid,uuid,bigint,bigint,uuid,uuid),
  public.complete_task(uuid,uuid,bigint,bigint,uuid) from public,anon,authenticated;
grant execute on function public.list_tasks(uuid),
  public.save_task(uuid,uuid,bigint,bigint,uuid,uuid,text,text,timestamptz),
  public.assign_task(uuid,uuid,bigint,bigint,uuid,uuid),
  public.complete_task(uuid,uuid,bigint,bigint,uuid) to authenticated;
commit;
