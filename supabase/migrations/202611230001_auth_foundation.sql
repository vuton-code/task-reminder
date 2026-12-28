-- Fresh pilot only. No existing Django data or identity imports.
begin;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
revoke create on schema public from public, anon, authenticated;
-- Apply fail-closed defaults to future objects created by the migration owner.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

create table private.revoked_sessions (
  session_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  revoked_at timestamptz not null default now()
);
-- No client policies: only the constrained owner-executed functions access these rows.
alter table private.revoked_sessions enable row level security;
revoke all on private.revoked_sessions from public, anon, authenticated;

create function private.verified_actor() returns uuid
language sql stable security definer set search_path = '' as $$
  select u.id
  from auth.users u
  join auth.sessions s on s.user_id = u.id
  where u.id = auth.uid()
    and s.id::text = auth.jwt()->>'session_id'
    and not coalesce(u.is_anonymous, false)
    and u.email_confirmed_at is not null
    and (s.not_after is null or s.not_after > now())
    and not exists (select 1 from private.revoked_sessions r where r.session_id = s.id)
    and exists (
      select 1 from jsonb_array_elements(
        case when jsonb_typeof(auth.jwt()->'amr') = 'array' then auth.jwt()->'amr' else '[]'::jsonb end
      ) a where a->>'method' = 'oauth'
    )
    and exists (
      select 1 from auth.identities i where i.user_id = u.id and i.provider = 'google'
      and i.identity_data->'email_verified' = 'true'::jsonb
      and lower(i.identity_data->>'email') = lower(u.email)
      and nullif(i.identity_data->>'sub', '') is not null
    )
    and not exists (select 1 from auth.identities i where i.user_id = u.id and i.provider <> 'google')
  limit 1;
$$;
revoke all on function private.verified_actor() from public, anon, authenticated;
-- Schema is not exposed by PostgREST; this one predicate is callable for RLS only.
grant usage on schema private to authenticated;
grant execute on function private.verified_actor() to authenticated;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 100),
  timezone text not null default 'UTC' check (char_length(timezone) between 1 and 100),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
create policy profile_read_self on public.profiles for select to authenticated
  using (id = (select private.verified_actor()));

create function public.bootstrap_profile() returns public.profiles
language plpgsql security definer set search_path = '' as $$
declare actor uuid := private.verified_actor(); result public.profiles; profile_name text;
begin
  if actor is null then raise exception 'A verified Google session is required.' using errcode = '42501'; end if;
  select coalesce(nullif(left(btrim(i.identity_data->>'full_name'), 100), ''), 'Member')
    into profile_name from auth.identities i where i.user_id = actor and i.provider = 'google' limit 1;
  insert into public.profiles(id, display_name) values (actor, profile_name) on conflict (id) do nothing;
  select * into result from public.profiles where id = actor;
  return result;
end;
$$;
revoke all on function public.bootstrap_profile() from public, anon, authenticated;
grant execute on function public.bootstrap_profile() to authenticated;

create function public.update_preferences(display_name text, timezone text) returns public.profiles
language plpgsql security definer set search_path = '' as $$
declare actor uuid := private.verified_actor(); result public.profiles;
begin
  if actor is null then raise exception 'A verified Google session is required.' using errcode = '42501'; end if;
  if display_name is null or char_length(btrim(display_name)) not between 1 and 100 or timezone is null or
      not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = timezone) then
    raise exception 'Enter a name and valid time zone.' using errcode = '22023';
  end if;
  update public.profiles p set display_name = btrim(update_preferences.display_name),
    timezone = update_preferences.timezone where p.id = actor returning * into result;
  if result.id is null then raise exception 'Profile is not ready.' using errcode = '22023'; end if;
  return result;
end;
$$;
revoke all on function public.update_preferences(text, text) from public, anon, authenticated;
grant execute on function public.update_preferences(text, text) to authenticated;

-- Idempotent application revocation comes BEFORE the SDK's best-effort Auth sign-out.
-- It accepts no identity/session arguments and cannot end another device's session.
create function public.end_current_session() returns void
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); session uuid;
begin
  if actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
  select s.id into session from auth.sessions s where s.user_id = actor and s.id::text = auth.jwt()->>'session_id';
  if session is null then return; end if; -- Already removed by Auth: no remaining app access.
  insert into private.revoked_sessions(session_id, user_id) values(session, actor) on conflict do nothing;
end;
$$;
revoke all on function public.end_current_session() from public, anon, authenticated;
grant execute on function public.end_current_session() to authenticated;
commit;
