-- Step 88. Run this entire block in the pilot SQL Editor.
-- The synthetic link stays inside PostgreSQL. No rows or secrets are printed.
do $check$
declare
  link_value text;
  expected jsonb;
  actual jsonb;
begin
  select extensions.pgp_sym_decrypt(i.encrypted_token, private.invitation_key()),
         jsonb_build_object('project_name', p.name, 'inviter_name', u.display_name)
    into strict link_value, expected
    from private.invitations i
    join public.projects p on p.id=i.project_id
    join public.memberships m on m.project_id=p.id and m.id=i.inviter_id
    join public.profiles u on u.id=m.active_user_id
    join private.mutation_receipts r on r.result_id=i.id and r.actor=p.owner_id
    where p.name='Task Test' and m.active_user_id=p.owner_id
      and r.operation='create_invitation'
      and r.request_id='7b563f34-f425-4c42-a2dc-15e97e7d0477'
      and i.recipient_email='draft-check@example.test'
      and i.status='pending' and i.expires_at>clock_timestamp();

  set local role anon;
  if current_user <> 'anon' or auth.uid() is not null then
    raise exception 'Anonymous context required';
  end if;
  actual := public.preview_invitation(link_value);
  if actual is distinct from expected then
    raise exception 'Preview missing, incorrect or contains unexpected data';
  end if;
  begin
    perform public.preview_invitation('invalid');
    raise exception 'Invalid preview was allowed';
  exception when insufficient_privilege then
    if sqlerrm <> 'Invitation unavailable' then
      raise exception 'Unexpected invalid preview response';
    end if;
  end;
  reset role;
exception
  when no_data_found or too_many_rows then
    raise exception 'Expected one active synthetic invitation. Recheck Step 87.';
end
$check$;
