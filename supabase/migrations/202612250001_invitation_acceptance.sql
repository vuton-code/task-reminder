-- Migration 8. Serialise membership changes and cancellation on the project first.
begin;

create function public.preview_invitation(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  preview jsonb;
begin
  if octet_length(p_token)=64 then
    select jsonb_build_object('project_name',p.name,'inviter_name',u.display_name)
      into preview from private.invitations i
      join public.projects p on p.id=i.project_id
      join public.memberships m on m.project_id=p.id and m.id=i.inviter_id
      join public.profiles u on u.id=m.user_id
      where i.id=private.invitation_id(p_token) and i.status='pending'
        and i.expires_at>clock_timestamp();
  end if;
  if preview is null then raise insufficient_privilege using message='Invitation unavailable'; end if;
  return preview;
end $$;

create function public.accept_invitation(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  uid uuid := private.verified_actor();
  invitation private.invitations%rowtype;
  pid uuid;
  mid uuid;
begin
  if uid is null or octet_length(p_token) is distinct from 64 then
    raise insufficient_privilege using message='Invitation unavailable';
  end if;
  select p.id into pid from public.projects p join private.invitations i on i.project_id=p.id
    where i.id=private.invitation_id(p_token) for update of p;
  select * into invitation from private.invitations
    where project_id=pid and id=private.invitation_id(p_token) for update;
  if not found or private.verified_actor() is distinct from uid or not exists (
    select from auth.users where id=uid and lower(email)=invitation.recipient_email
  ) then raise insufficient_privilege using message='Invitation unavailable'; end if;

  select id into mid from public.memberships where project_id=pid and active_user_id=uid;
  if invitation.status='accepted' and mid=invitation.accepted_membership_id then
    return jsonb_build_object('project_id',pid,'membership_id',mid);
  end if;
  if invitation.status<>'pending' or mid is not null then
    raise insufficient_privilege using message='Invitation unavailable';
  end if;
  perform public.bootstrap_profile();
  insert into public.memberships(project_id,user_id,joined_at)
    values(pid,uid,clock_timestamp()) returning id into mid;
  -- Check the deadline at consumption. Failure rolls back the new membership too.
  update private.invitations set status='accepted',accepted_membership_id=mid,version=version+1
    where id=invitation.id and status='pending' and expires_at>clock_timestamp();
  if not found then raise insufficient_privilege using message='Invitation unavailable'; end if;
  update public.projects set version=version+1 where id=pid;
  return jsonb_build_object('project_id',pid,'membership_id',mid);
end $$;

create function public.cancel_invitation(p_project_id uuid,p_invitation_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  owner uuid;
begin
  perform private.require_manager_permission(p_project_id,'invite');
  select owner_id into owner from public.projects where id=p_project_id for update;
  perform private.require_manager_permission(p_project_id,'invite');
  update private.invitations i set status='cancelled',version=version+1
    where i.project_id=p_project_id and i.id=p_invitation_id and i.status='pending'
      and i.expires_at>clock_timestamp() and (owner=private.verified_actor() or exists (
        select from public.memberships m where m.id=i.inviter_id and m.project_id=i.project_id
          and m.active_user_id=private.verified_actor()));
  if not found then raise insufficient_privilege using message='Invitation unavailable'; end if;
end $$;

revoke all on function public.preview_invitation(text),public.accept_invitation(text),
  public.cancel_invitation(uuid,uuid) from public,anon,authenticated;
grant execute on function public.preview_invitation(text),public.accept_invitation(text),
  public.cancel_invitation(uuid,uuid) to authenticated;
grant execute on function public.preview_invitation(text) to anon;
commit;
