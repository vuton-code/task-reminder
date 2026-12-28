-- Step 79. Read-only. No token, email, identifier or key in the result.
select count(*) as invitation_count,
  count(*) filter (where i.status='pending' and i.accepted_membership_id is null)=1 as pending,
  count(*) filter (where i.expires_at-i.created_at=interval '168 hours')=1 as seven_day_lifetime,
  count(*) filter (where r.result_id=i.id)=1 as receipt_matches
from private.invitations i
join public.projects p on p.id=i.project_id
join public.memberships m on m.project_id=p.id and m.id=i.inviter_id
left join private.mutation_receipts r on r.actor=m.user_id
  and r.operation='create_invitation'
  and r.request_id='7b563f34-f425-4c42-a2dc-15e97e7d0477'
where p.name='Task Test' and i.recipient_email='draft-check@example.test';
