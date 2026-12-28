-- Local helper input for the synthetic draft only. No invitation token or link.
select i.project_id::text || ':' || i.id::text as test_ids
from private.invitations i
join public.projects p on p.id=i.project_id
join private.mutation_receipts r on r.result_id=i.id and r.actor=p.owner_id
where p.name='Task Test' and i.recipient_email='draft-check@example.test'
  and i.status='pending' and i.expires_at>clock_timestamp()
  and r.operation='create_invitation'
  and r.request_id='7b563f34-f425-4c42-a2dc-15e97e7d0477';
