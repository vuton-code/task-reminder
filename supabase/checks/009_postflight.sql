-- Return a single boolean without invoking the reminder feed or reading user rows.
select count(*) = 1 and bool_and(
  oid = to_regprocedure('public.get_due_reminders(timestamptz,uuid,integer)')
  and prorettype = 'jsonb'::regtype and pronargdefaults = 3
  and prosecdef and provolatile = 's' and proconfig @> array['search_path=""']
  and has_function_privilege('authenticated', oid, 'EXECUTE')
  and not has_function_privilege('anon', oid, 'EXECUTE')
  and not exists (select from aclexplode(coalesce(proacl, acldefault('f', proowner)))
                  where grantee = 0 and privilege_type = 'EXECUTE')
) as ready_for_reminder_build
from pg_proc where pronamespace = 'public'::regnamespace and proname = 'get_due_reminders';
