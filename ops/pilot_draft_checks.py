"""Only run in the disposable pilot cluster. Never print draft contents."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Barrier
from uuid import uuid4

import psycopg


def check_drafts(db, actor, check, denied, project, manager, owner, session):
    create = 'select public.create_invitation(%s,%s,%s)'
    read = 'select public.get_invitation_draft(%s,%s)'
    request = (project, ' Guest+Test@Example.test ', uuid4())

    def value(query, args=None):
        return db.execute(query, args).fetchone()[0]

    def delegate(enabled):
        db.execute('reset role')
        db.execute("""update public.memberships set role='manager',can_invite=%s
                      where project_id=%s and user_id=%s""", (enabled, project, manager))
        actor()

    db.execute('reset role')
    db.execute("""create schema vault;
        create table vault.decrypted_secrets(name text, decrypted_secret text);
        insert into vault.decrypted_secrets values
          ('pilot_invitation_v1', encode(extensions.gen_random_bytes(32),'hex'))""")
    actor(role='anon')
    denied('anonymous cannot issue drafts', create, request)
    actor()
    denied('ordinary member cannot issue drafts', create, request)
    delegate(True)
    claims = value("select current_setting('request.jwt.claims')")
    gate = Barrier(2)

    def submit(_):
        with psycopg.connect(db.info.dsn, autocommit=True) as conn:
            conn.execute("select set_config('request.jwt.claims',%s,false)", (claims,))
            conn.execute('set role authenticated')
            gate.wait(timeout=10)
            return conn.execute(create, request).fetchone()[0]

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(submit, range(2))
    check('concurrent manager submissions recover identical draft', first==second)
    key = (project, first['invitation_id'])
    check('normalized recipient preserves plus address', first['recipient_email']=='guest+test@example.test')
    check('draft lifetime exactly 168 hours', datetime.fromisoformat(first['expires_at']) -
          datetime.fromisoformat(first['created_at']) == timedelta(hours=168))
    check('reopen keeps original expiry and token', value(read, key)==first)
    check('normalized retry keeps original draft', value(create, (project,first['recipient_email'],request[2]))==first)
    for label, args in [
        ('changed recipient on retry', (project,'another@example.test',request[2])),
        ('missing mutation key', (project,'guest@example.test',None)),
        ('invalid email', (project,'bad@@example.test',uuid4())),
        ('header injection', (project,'a@example.test\nBcc: x@example.test',uuid4())),
    ]:
        try:
            value(create, args)
        except psycopg.errors.InvalidParameterValue:
            check(label+' rejected', True)
        else:
            raise AssertionError(label)

    db.execute('reset role')
    check('only one invitation persisted', value('select count(*) from private.invitations where project_id=%s',(project,))==1)
    actor(owner, session)
    check('owner may recover manager draft', value(read, key)==first)
    fresh = value(create, (project,first['recipient_email'],uuid4()))
    check('fresh owner request creates independent token', fresh['token']!=first['token'])
    actor()
    denied('manager cannot retrieve owner draft', read, (project,fresh['invitation_id']))
    delegate(False)
    denied('revocation prevents draft recovery', read, key)
    denied('revocation prevents creation replay', create, request)
    delegate(True)
    for state, change in [('expired',"created_at=now()-interval '168 hours',expires_at=now()"),
                          ('cancelled',"created_at=now(),expires_at=now()+interval '168 hours',status='cancelled'")]:
        db.execute('reset role')
        db.execute('update private.invitations set '+change+' where id=%s',(key[1],))
        actor()
        denied(state+' draft blocked', read, key)
        denied(state+' retry blocked', create, request)
    db.execute('reset role')
    db.execute("update public.memberships set role='member',can_invite=false where project_id=%s and user_id=%s",
               (project, manager))
    from pilot_acceptance_checks import check_acceptance
    check_acceptance(db, actor, check, denied, project, owner, session, delegate)
    db.execute('drop table vault.decrypted_secrets')
    db.execute('drop schema vault')
