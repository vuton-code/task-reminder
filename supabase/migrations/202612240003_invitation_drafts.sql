-- Apply after invitation_tokens. No existing rows change during installation.
begin;

create function public.get_invitation_draft(p_project_id uuid, p_invitation_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  draft private.invitations%rowtype;
  link_token text;
begin
  perform private.require_manager_permission(p_project_id,'invite');
  perform 1 from public.projects where id=p_project_id for share;
  perform private.require_manager_permission(p_project_id,'invite');
  select * into draft from private.invitations
    where project_id=p_project_id and id=p_invitation_id for share;
  if not found then raise insufficient_privilege using message='Draft unavailable'; end if;
  -- Recheck current owner or original inviter, pending status and database time.
  link_token := private.draft_token(draft.id);
  if link_token is null or draft.expires_at<=clock_timestamp() then
    raise insufficient_privilege using message='Draft unavailable';
  end if;
  return (select jsonb_build_object(
    'invitation_id',draft.id,'project_name',p.name,'inviter_name',u.display_name,
    'recipient_email',draft.recipient_email,'created_at',draft.created_at,
    'expires_at',draft.expires_at,'token',link_token)
    from public.projects p join public.memberships m on m.project_id=p.id
    join public.profiles u on u.id=m.user_id
    where p.id=p_project_id and m.id=draft.inviter_id);
end $$;

create function public.create_invitation(p_project_id uuid, p_recipient_email text, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  uid uuid := private.verified_actor();
  email text;
  fingerprint bytea;
  receipt private.mutation_receipts%rowtype;
  invitation uuid;
begin
  perform private.require_manager_permission(p_project_id,'invite');
  if p_request_id is null or p_recipient_email is null or octet_length(p_recipient_email)>320 then
    raise invalid_parameter_value;
  end if;
  email := lower(btrim(p_recipient_email));
  if octet_length(email)>254 or octet_length(split_part(email,'@',1))>64
     or email !~ '^[a-z0-9!#$%&''*+/=?^_`{|}~-]+([.][a-z0-9!#$%&''*+/=?^_`{|}~-]+)*@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?([.][a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' then
    raise invalid_parameter_value using message='Check the recipient email';
  end if;
  perform 1 from public.projects where id=p_project_id for update;
  perform private.require_manager_permission(p_project_id,'invite');
  fingerprint := sha256(convert_to(jsonb_build_array(p_project_id,email)::text,'UTF8'));
  select * into receipt from private.mutation_receipts r
    where r.actor=uid and r.operation='create_invitation' and r.request_id=p_request_id;
  if found then
    if receipt.payload_hash<>fingerprint then
      raise invalid_parameter_value using message='Request ID already used';
    end if;
    invitation := receipt.result_id;
  else
    invitation := private.issue_invitation(p_project_id,email);
    insert into private.mutation_receipts(actor,operation,request_id,payload_hash,result_id)
      values(uid,'create_invitation',p_request_id,fingerprint,invitation)
      on conflict do nothing;
    if not found then
      -- A concurrent request reused the same key in a different project. Roll back issuance.
      raise invalid_parameter_value using message='Request ID already used';
    end if;
  end if;
  return public.get_invitation_draft(p_project_id,invitation);
end $$;

revoke all on function public.get_invitation_draft(uuid,uuid),
  public.create_invitation(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.get_invitation_draft(uuid,uuid),
  public.create_invitation(uuid,text,uuid) to authenticated;
commit;
