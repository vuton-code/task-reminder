-- Metadata only. Never read secret rows or invoke Vault routines.
with clients(client) as (values ('anon'::name), ('authenticated'::name)),
access_checks as (
  select client, has_schema_privilege(client, 'vault', 'USAGE') as can_use
  from clients
)
select client,
  not has_schema_privilege(client, 'vault', 'CREATE') as cannot_create,
  not can_use or not (
    has_any_column_privilege(client, 'vault.secrets', 'SELECT') or
    has_any_column_privilege(client, 'vault.decrypted_secrets', 'SELECT')
  ) as cannot_read,
  not can_use or not exists (
    select 1 from pg_proc p
    where p.pronamespace = 'vault'::regnamespace
      and has_function_privilege(client, p.oid, 'EXECUTE')
  ) as cannot_call
from access_checks order by client;
