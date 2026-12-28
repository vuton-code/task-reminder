-- Read-only structural guard. Require one true result AND reviewed migration 8 evidence.
select to_regprocedure('public.accept_invitation(text)') is not null
   and to_regprocedure('public.cancel_invitation(uuid,uuid)') is not null
   and to_regprocedure('public.list_tasks(uuid)') is not null
   and to_regprocedure('private.verified_actor()') is not null
   and (select count(*) = 3 from pg_attribute
        where attrelid = 'public.tasks'::regclass and not attisdropped
          and attname in ('reminder_at', 'schedule_generation', 'assignment_generation'))
   and not exists (
     select from pg_proc where pronamespace = 'public'::regnamespace
     and proname = 'get_due_reminders'
   ) as ready_for_009;
