"""Synthetic users only, in the disposable pilot database."""
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import UUID, uuid4

import psycopg


def check_acceptance(db, actor, check, denied, project, owner, session, delegate):
    preview = 'select public.preview_invitation(%s)'
    accept = 'select public.accept_invitation(%s)'
    cancel = 'select public.cancel_invitation(%s,%s)'
    guest, sid = str(uuid4()), str(uuid4())
    email = 'New.Guest@example.test'

    def value(sql, args=()):
        return db.execute(sql, args).fetchone()[0]

    def invite(address=email):
        return value('select public.create_invitation(%s,%s,%s)', (project, address, uuid4()))

    def recipient():
        actor(guest, sid)

    def denied_cancellation(label, target):
        # Compare the complete fixture row without displaying any of its fields.
        def snapshot():
            db.execute('reset role')
            try:
                return db.execute("""select * from private.invitations
                    where project_id=%s and id=%s and status='pending'
                    and expires_at>clock_timestamp()""", target).fetchone()
            finally:
                db.execute('set role authenticated')

        before = snapshot()
        denied(label, cancel, target)
        check(label + ' leaves live invitation unchanged', before is not None and snapshot() == before)

    def active():
        db.execute('reset role')
        return db.execute("""select id,role,can_invite,can_assign from public.memberships
            where project_id=%s and active_user_id=%s""", (project, guest)).fetchall()

    db.execute('reset role')
    db.execute('insert into auth.users(id,email,email_confirmed_at) values(%s,%s,now())', (guest,email))
    db.execute('insert into auth.sessions values(%s,%s,null)', (sid,guest))
    db.execute('insert into auth.identities values(%s,%s,%s,%s)',
               (uuid4(),guest,'google',json.dumps(dict(email=email,email_verified=False,sub=guest))))
    delegate(True)
    draft = invite()
    token = (draft['token'],)
    key = (project,draft['invitation_id'])
    denied('wrong verified account cannot accept', accept, token)
    actor(role='anon')
    check('anonymous preview limited to project and inviter names', value(preview, token)==
          {k:draft[k] for k in ('project_name','inviter_name')})
    denied('invalid anonymous preview denied', preview, ('0'*64,))
    denied('anonymous acceptance denied', accept, token)
    denied('anonymous cancellation denied', cancel, key)
    recipient()
    denied('unverified Google identity denied', accept, token)
    db.execute('reset role')
    db.execute("""update auth.identities set identity_data=jsonb_set(identity_data,
               '{email_verified}','true') where user_id=%s""", (guest,))
    actor(guest,sid,method='password')
    denied('non-OAuth acceptance denied', accept, token)
    recipient()
    for bad in (None, 'x'*4096, '0'*64):
        denied('invalid preview rejected', preview, (bad,))
        denied('invalid acceptance rejected', accept, (bad,))
    check('preview contains exactly two permitted names', value(preview, token)==
          {k:draft[k] for k in ('project_name','inviter_name')})
    check('pending recipient sees no project or roster',
          not db.execute('select * from public.list_projects()').fetchall() and
          not db.execute('select * from public.list_members(%s)', (project,)).fetchall())
    check('pending recipient sees no tasks',
          not db.execute('select * from public.list_tasks(%s)', (project,)).fetchall())
    check('preview never joins', not active())
    delegate(False)
    denied_cancellation('revoked manager cannot cancel own', key)
    actor(owner,session)
    value(cancel,key)
    denied('cancelled draft unavailable','select public.get_invitation_draft(%s,%s)',key)
    own = invite()
    delegate(True)
    denied_cancellation('manager cannot cancel owner invitation', (project,own['invitation_id']))
    extra = invite()
    value(cancel,(project,extra['invitation_id']))
    denied('manager cancellation final', preview, (extra['token'],))
    denied('manager cancelled draft unavailable', 'select public.get_invitation_draft(%s,%s)',
           (project,extra['invitation_id']))
    recipient()
    denied('manager cancelled invitation cannot be accepted', accept, (extra['token'],))
    denied('cancelled preview unavailable', preview, token)
    denied('copied cancelled link fails', accept, token)
    db.execute('reset role')
    db.execute("""update private.invitations set created_at=now()-interval '168 hours',
               expires_at=now() where id=%s""", (own['invitation_id'],))
    recipient()
    denied('expired preview denied',preview,(own['token'],))
    denied('expired acceptance denied',accept,(own['token'],))
    check('expired acceptance rolled back',not active())
    actor(owner,session)
    denied('expired cancellation denied',cancel,(project,own['invitation_id']))
    owner_claims = value("select current_setting('request.jwt.claims')")
    recipient()
    db.execute('select public.bootstrap_profile()')
    existing = value('select public.create_project(%s,%s)', ('Other project',uuid4()))
    claims = value("select current_setting('request.jwt.claims')")

    def race(draft, compete):
        barrier = Barrier(2)

        def run(cancelling):
            with psycopg.connect(db.info.dsn,autocommit=True) as worker:
                worker.execute("select set_config('request.jwt.claims',%s,false)",
                               (owner_claims if cancelling else claims,))
                worker.execute('set role authenticated')
                barrier.wait(timeout=10)
                try:
                    if cancelling:
                        worker.execute(cancel,(project,draft['invitation_id']))
                        return 'cancelled'
                    return worker.execute(accept,(draft['token'],)).fetchone()[0]
                except psycopg.errors.InsufficientPrivilege:
                    return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            return list(pool.map(run,[False,compete]))

    def remove():
        db.execute('reset role')
        db.execute("""update public.memberships set left_at=clock_timestamp()
                   where project_id=%s and active_user_id=%s""",(project,guest))

    actor(owner,session)
    first, second = race(invite(),True)
    check('accept and cancel have one winner', (first is None) != (second is None)
          and bool(active()) == bool(first))
    remove()
    delegate(True)
    fresh = invite()
    delegate(False)
    first, second = race(fresh,False)
    check('concurrent acceptance returns same membership after inviter loses permission',
          first and first==second and first['project_id']==str(project))
    check('only one regular membership', active()==[(UUID(first['membership_id']),'member',False,False)])
    actor(owner,session)
    denied('accepted invitation cannot be cancelled',cancel,(project,fresh['invitation_id']))
    recipient()
    check('existing project retained alongside new project',
          {row[0] for row in db.execute('select id from public.list_projects()')} == {existing,project})
    old = (fresh['token'],)
    denied('accepted link no longer previews',preview,old)
    check('retry returns original membership',value(accept,old)==first)
    remove()
    recipient()
    denied('removed user cannot replay',accept,old)
    check('removal remains effective',not active())
    actor(owner,session)
    new = invite()
    recipient()
    check('fresh invitation creates different membership',value(accept,(new['token'],))!=first)
    denied('old link cannot address replacement membership',accept,old)
    remove()
