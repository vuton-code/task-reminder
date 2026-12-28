-- TEST ONLY: minimal Auth contract for isolated PostgreSQL policy tests.
-- Not a replacement for Supabase Auth/GoTrue or managed integration evidence.
do $$
begin
  if session_user <> 'pilot_test_admin' or current_database() <> 'postgres'
     or inet_server_addr() is distinct from inet '127.0.0.1'
     or to_regnamespace('auth') is not null then
    raise exception 'Auth fixture requires a fresh disposable loopback cluster';
  end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create schema auth;
create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz,
 is_anonymous boolean default false, raw_user_meta_data jsonb default '{}'::jsonb);
create table auth.sessions(id uuid primary key, user_id uuid references auth.users(id), not_after timestamptz);
create table auth.identities(id uuid primary key, user_id uuid references auth.users(id), provider text, identity_data jsonb);
create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
grant usage on schema public, auth to authenticated, anon;
grant execute on function auth.jwt(), auth.uid() to authenticated, anon;
