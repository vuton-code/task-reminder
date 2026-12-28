-- Read only. Check prerequisites and count matching names even with unexpected signatures.
select
  to_regprocedure('private.invitation_id(text)') is not null as token_lookup,
  to_regprocedure('public.create_invitation(uuid,text,uuid)') is not null as create_draft,
  to_regprocedure('public.get_invitation_draft(uuid,uuid)') is not null as read_draft,
  count(*) filter (where n.nspname='public') as public_matches,
  count(*) filter (where n.nspname<>'public') as other_schema_matches
from pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid=p.pronamespace
where p.proname in ('preview_invitation','accept_invitation','cancel_invitation');
