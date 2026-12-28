-- Private primitives only. Calling RPCs must lock project before invitation.
begin;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create function private.invitation_key() returns text
language plpgsql security invoker set search_path='' as $$
declare secret text;
begin
  select decrypted_secret into strict secret from vault.decrypted_secrets
    where name='pilot_invitation_v1';
  if secret is null or length(secret)<32 then raise exception 'Invalid invitation configuration'; end if;
  return secret;
exception when others then
  raise exception 'Invitation key unavailable';
end $$;

create function private.issue_invitation(project uuid, recipient text) returns uuid
language plpgsql security invoker set search_path='' as $$
declare
  sender uuid;
  invitation uuid;
  token text;
  issued timestamptz;
begin
  select m.id into sender from public.memberships m join public.projects p on p.id=m.project_id
    where p.id=project and m.active_user_id=private.verified_actor()
      and (p.owner_id=m.user_id or m.can_invite);
  if sender is null then raise insufficient_privilege; end if;
  token := encode(extensions.gen_random_bytes(32),'hex');
  issued := clock_timestamp();
  insert into private.invitations(project_id,inviter_id,recipient_email,token_digest,encrypted_token,created_at,expires_at)
    values(project,sender,recipient,sha256(convert_to(token,'UTF8')),
      extensions.pgp_sym_encrypt(token,private.invitation_key(),'cipher-algo=aes256'),
      issued,issued+interval '168 hours') returning id into invitation;
  return invitation;
end $$;

-- Caller checks status including accepted replay, expiry and recipient.
create function private.invitation_id(token text) returns uuid
language sql stable strict security invoker set search_path='' as $$
  select id from private.invitations where token ~ '^[0-9a-f]{64}$'
    and token_digest=sha256(convert_to(token,'UTF8'))
$$;

create function private.draft_token(invitation uuid) returns text
language plpgsql security invoker set search_path='' as $$
declare
  ciphertext bytea;
  token text;
begin
  select i.encrypted_token into ciphertext from private.invitations i
    join public.projects p on p.id=i.project_id
    join public.memberships m on m.project_id=p.id
    where i.id=invitation and i.status='pending' and i.expires_at>clock_timestamp()
      and m.active_user_id=private.verified_actor()
      and (p.owner_id=m.user_id or (m.id=i.inviter_id and m.can_invite));
  if not found then return null; end if;
  token := extensions.pgp_sym_decrypt(ciphertext,private.invitation_key());
  if private.invitation_id(token) is distinct from invitation then
    raise exception 'Invitation unavailable';
  end if;
  return token;
end $$;

revoke all on function private.invitation_key(),private.issue_invitation(uuid,text),
  private.invitation_id(text),private.draft_token(uuid) from public,anon,authenticated;
commit;
