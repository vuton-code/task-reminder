-- Configuration only. Never send a token or a draft to test logging.
-- The editor session and API role overrides are separate evidence.
with names(setting) as (values
  ('log_statement'), ('log_min_duration_statement'),
  ('log_min_duration_sample'), ('log_transaction_sample_rate'),
  ('log_parameter_max_length'), ('log_parameter_max_length_on_error'),
  ('pgaudit.log_parameter')
), overrides as (
  select r.rolname, s.setdatabase, split_part(v, '=', 1) as setting,
         split_part(v, '=', 2) as configured
  from pg_db_role_setting s
  join pg_roles r on r.oid=s.setrole
  cross join lateral unnest(s.setconfig) v
  where r.rolname in ('authenticator','authenticated','anon')
    and s.setdatabase in (0,(select oid from pg_database where datname=current_database()))
)
select n.setting, current_setting(n.setting,true) as editor_value,
  coalesce(string_agg(o.rolname || case when o.setdatabase=0 then ' (role)' else ' (database)' end
    || '=' || o.configured, ', ' order by o.rolname,o.setdatabase),'none') as role_overrides
from names n left join overrides o using (setting)
group by n.setting order by n.setting;
