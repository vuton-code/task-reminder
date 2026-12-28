-- P032. Each page reflects current access and schedules at statement start.
begin;

create function public.get_due_reminders(
  p_after_at timestamptz default null,
  p_after_id uuid default null,
  p_limit integer default 50
) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid := private.verified_actor();
  server_time timestamptz := statement_timestamp();
begin
  if actor is null then raise insufficient_privilege; end if;
  if (p_after_at is null) <> (p_after_id is null) or p_limit is null
     or p_limit not between 1 and 100 then
    raise invalid_parameter_value;
  end if;

  return (
    with candidates as (
      select t.id, t.project_id, t.title, t.reminder_at, t.created_at, t.assigned_at,
             t.version, t.created_by,
             t.id::text || ':' || t.schedule_generation || ':' || t.assignment_generation as occurrence_key
      from public.memberships m
      join public.tasks t on t.project_id=m.project_id and t.assignee_id=m.id
      where m.active_user_id=actor and t.status='open' and t.reminder_at<=server_time
        and (p_after_at is null or (t.reminder_at,t.id)>(p_after_at,p_after_id))
      order by t.reminder_at,t.id
      limit p_limit+1
    ), page as (
      select * from candidates order by reminder_at,id limit p_limit
    )
    select jsonb_build_object(
      'server_time',server_time,
      'items',coalesce(jsonb_agg(jsonb_build_object(
        'id',p.id,'project_id',p.project_id,'title',p.title,
        'link','#/projects/' || p.project_id || '/tasks/' || p.id,
        'reminder_at',p.reminder_at,'created_at',p.created_at,'assigned_at',p.assigned_at,
        'creator_name',c.display_name,'version',p.version,'occurrence_key',p.occurrence_key
      ) order by p.reminder_at,p.id),'[]'::jsonb),
      'next_cursor',case when (select count(*) from candidates)>p_limit then
        (select jsonb_build_object('reminder_at',reminder_at,'id',id)
         from page order by reminder_at desc,id desc limit 1) end
    )
    from page p left join public.profiles c on c.id=p.created_by
  );
end $$;

revoke all on function public.get_due_reminders(timestamptz,uuid,integer) from public,anon;
grant execute on function public.get_due_reminders(timestamptz,uuid,integer) to authenticated;
commit;
