-- Read only. Resolve the three migration 8 signatures without calling them.
select
  to_regprocedure('public.preview_invitation(text)') is not null as preview_installed,
  to_regprocedure('public.accept_invitation(text)') is not null as acceptance_installed,
  to_regprocedure('public.cancel_invitation(uuid,uuid)') is not null as cancellation_installed;
