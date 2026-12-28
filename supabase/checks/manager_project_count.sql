-- Step 97B. Check across all owners before creating the test project.
select count(*) as matching_projects
from public.projects
where lower(trim(name)) = 'manager cancellation test';
