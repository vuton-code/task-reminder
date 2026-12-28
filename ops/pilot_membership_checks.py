"""Membership contract checks against the disposable database in test_pilot_security."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4
import json
import psycopg
from pilot_group_checks import check_groups
from pilot_task_checks import check_tasks
from pilot_reminder_checks import check_reminders, check_reminder_lifecycle


def test_memberships(db, check):
    db.execute('reset role')
    people = [(uuid4(), uuid4()) for _ in range(4)]
    for uid, sid in people:
        email = f'{uid}@example.test'
        db.execute('insert into auth.users(id,email,email_confirmed_at) values(%s,%s,now())', (uid,email))
        identity = dict(email=email,email_verified=True,sub=str(uid))
        db.execute("insert into auth.identities values(%s,%s,'google',%s)", (uuid4(),uid,json.dumps(identity)))
        db.execute('insert into auth.sessions values(%s,%s,null)',(sid,uid))
        db.execute("insert into public.profiles(id,display_name) values(%s,'Tester')",(uid,))

    def login(i, conn=db):
        uid, sid = people[i]
        claims = dict(sub=str(uid),session_id=str(sid),amr=[{'method':'oauth'}])
        conn.execute('reset role')
        conn.execute("select set_config('request.jwt.claims',%s,false)",(json.dumps(claims),))
        conn.execute('set role authenticated')

    def run(query, *args):
        return db.execute(query,args).fetchall()

    def reject(label, query, args, code='42501'):
        try:
            run(query,*args)
        except psycopg.Error as exc:
            if exc.sqlstate != code:
                raise
            check(label,True)
        else:
            raise AssertionError(label)

    def seed(name):
        login(0)
        pid = run('select public.create_project(%s,%s)',name,uuid4())[0][0]
        db.execute('reset role')
        ids = [run('select id from public.memberships where project_id=%s',pid)[0][0]]
        for uid,_ in people[1:3]:
            ids.append(run('insert into public.memberships(project_id,user_id) values(%s,%s) returning id',pid,uid)[0][0])
        return pid,ids

    db.execute('begin')
    check_reminders(db, check, login, seed, run, reject, people)
    check_reminder_lifecycle(db, check, login, seed, run, reject)
    db.execute('rollback')
    # A narrow test-only entry point simulates future invitation and assignment RPCs.
    db.execute("""create function public.test_permission(uuid,text) returns void
        language sql security definer set search_path='' as $$
          select private.require_manager_permission($1,$2)
        $$""")
    db.execute('revoke all on function public.test_permission(uuid,text) from public,anon')
    db.execute('grant execute on function public.test_permission(uuid,text) to authenticated')
    a, ma = seed('Roles A')
    b, mb = seed('Roles B')
    role = 'select public.change_member_role(%s,%s,%s,%s,%s,%s,%s,%s)'
    transfer = 'select public.transfer_ownership(%s,%s,%s,%s,%s)'
    remove = 'select public.remove_member(%s,%s,%s,%s,%s)'
    leave = 'select public.leave_project(%s,%s,%s)'
    roster = 'select role,can_invite,can_assign from public.list_members(%s) where membership_id=%s'
    permit = 'select public.test_permission(%s,%s)'

    def permissions(i, pid, invite, assign):
        login(i)
        for action,allowed in [('invite',invite),('assign',assign)]:
            label = f'actor {i} {action} allowed={allowed} in {"A" if pid==a else "B"}'
            if allowed:
                check(label,len(run(permit,pid,action))==1)
            else:
                reject(label,permit,(pid,action))

    permissions(0,a,True,True)
    permissions(3,a,False,False)
    permissions(2,a,False,False)
    login(0)
    reject('owner cannot leave',leave,(a,1,uuid4()))
    reject('owner cannot be removed',remove,(a,ma[0],1,1,uuid4()))
    reject('no direct owner role',role,(a,ma[1],1,1,uuid4(),'owner',False,False),'22023')
    reject('member grants forbidden',role,(a,ma[1],1,1,uuid4(),'member',True,False),'22023')
    reject('regular member cannot receive ownership',transfer,(a,ma[1],1,1,uuid4()))
    for query in [role,remove,transfer]:
        extra = ('manager',True,True) if query==role else ()
        reject('cross-project target denied',query,(a,mb[1],1,1,uuid4(),*extra))
    for v,flags in enumerate([(False,False),(True,False),(False,True),(True,True),(False,False)],1):
        login(0)
        args=(a,ma[1],v,v,uuid4(),'manager',*flags)
        run(role,*args)
        run(role,*args)
        check('role retry applies once',run('select version from public.list_projects() where id=%s',a)==[(v+1,)])
        permissions(1,a,*flags)
        permissions(1,b,False,False)
        for i in (1,2,3):
            login(i)
            reject('nonowner cannot grant',role,(a,ma[2],v+1,1,uuid4(),'manager',True,True))
            reject('nonowner cannot remove',remove,(a,ma[2],v+1,1,uuid4()))
            reject('nonowner cannot transfer',transfer,(a,ma[1],v+1,v+1,uuid4()))
    login(0)
    reject('request key payload conflict',role,(*args[:-1],True),'22023')
    reject('stale project rejected',remove,(a,ma[1],5,6,uuid4()),'PT409')
    reject('stale membership rejected',remove,(a,ma[1],6,5,uuid4()),'PT409')
    run(role,a,ma[1],6,6,uuid4(),'member',False,False)
    check('demotion effective',run(roster,a,ma[1])==[('member',False,False)])
    run(role,a,ma[1],7,7,uuid4(),'manager',False,False)
    handoff=(a,ma[1],8,8,uuid4())
    run(transfer,*handoff)
    run(transfer,*handoff)
    check('previous owner now fully delegated',run(roster,a,ma[0])==[('manager',True,True)])
    check('new owner has authority',run(roster,a,ma[1])==[('owner',True,True)])
    reject('previous owner loses removal authority',remove,(a,ma[2],9,1,uuid4()))
    reject('previous owner loses role authority',role,(a,ma[2],9,1,uuid4(),'manager',True,True))
    reject('previous owner loses transfer authority',transfer,(a,ma[2],9,1,uuid4()))
    login(1)
    reject('new owner cannot leave',leave,(a,9,uuid4()))

    db.execute('reset role')
    for pid,ids in [(a,ma),(b,mb)]:
        group=run("insert into public.groups(project_id,name) values(%s,'Design') returning id",pid)[0][0]
        for mid in [ids[0],ids[2]]:
            db.execute('insert into public.group_memberships(project_id,group_id,membership_id) values(%s,%s,%s)',(pid,group,mid))
            db.execute("""insert into public.tasks(project_id,title,assignee_id,assigned_at,created_by,reminder_at)
                values(%s,'Review',%s,now(),%s,now())""",(pid,mid,people[0][0]))
    reject('cross-project group membership rejected',
           'insert into public.group_memberships(project_id,group_id,membership_id) values(%s,%s,%s)',
           (b,group,ma[2]),'23503')
    login(1)
    removal=(a,ma[2],9,1,uuid4())
    run(remove,*removal)
    run(remove,*removal)
    reject('departed target rejected',role,(a,ma[2],10,2,uuid4(),'manager',True,True))
    login(2)
    check('removed member cannot list project',run('select id from public.list_projects()')==[(b,)])
    check('removed member cannot see roster',not run(roster,a,ma[1]))
    login(0)
    departure=(a,10,uuid4())
    run(leave,*departure)
    run(leave,*departure)
    check('former owner leaves only A',run('select id,role from public.list_projects()')==[(b,'owner')])
    permissions(0,a,False,False)
    db.execute('reset role')
    check('leave and removal clear only A group links',run('select project_id from public.group_memberships where project_id in (%s,%s)',a,b)==[(b,),(b,)])
    check('A tasks retained and unassigned',run("""select assignee_id,assigned_at,version,assignment_generation,created_by
        from public.tasks where project_id=%s""",a)==[(None,None,2,2,people[0][0])]*2)
    check('B task assignments unchanged',run('select count(*) from public.tasks where project_id=%s and assignee_id is not null and version=1',b)==[(2,)])
    reject('inactive assignee rejected','update public.tasks set assignee_id=%s,assigned_at=now() where project_id=%s',(ma[2],a),'23503')
    login(3)
    reject('outsider cannot leave on behalf of a member',leave,(b,1,uuid4()))
    reject('private helper not exposed','select private.require_manager_permission(%s,%s)',(b,'assign'))
    db.execute('reset role')
    db.execute('set role anon')
    for query in [role,transfer,remove,leave]:
        values=(b,1,uuid4()) if query==leave else (b,mb[1],1,1,uuid4())
        if query==role: values+=('manager',True,True)
        reject('anonymous mutation denied',query,values)

    race,ids=seed('Race')
    login(0)
    run(role,race,ids[1],1,1,uuid4(),'manager',True,False)
    barrier=Barrier(2)
    def compete(query):
        with psycopg.connect(db.info.dsn,autocommit=True,connect_timeout=5) as worker:
            login(0,worker)
            worker.execute("set statement_timeout='8s'")
            barrier.wait(timeout=5)
            try:
                worker.execute(query,(race,ids[1],2,2,uuid4()))
                return True
            except psycopg.Error as exc:
                if exc.sqlstate not in ('42501','PT409'): raise
                return False
    with ThreadPoolExecutor(max_workers=2) as pool:
        wins=list(pool.map(compete,[transfer,remove]))
    check('transfer and removal have one winner',sum(wins)==1)
    db.execute('reset role')
    check('race preserves exactly one active owner',run("""select m.id,p.version from public.projects p
        join public.memberships m on m.project_id=p.id and m.active_user_id=p.owner_id
        where p.id=%s""",race)==[(ids[1] if wins[0] else ids[0],3)])
    login(0)
    check_groups(db, check, login, seed, run, reject, people)
    task_project = check_tasks(db, check, login, seed, run, reject, people)
    run('select public.end_current_session()')
    reject('revoked session loses reminders','select public.get_due_reminders()',())
    check('revoked session loses task list',run('select * from public.list_tasks(%s)',task_project)==[])
    reject('revoked task save denied','select public.save_task(%s,null,12,null,%s,null,null,null,null)',(task_project,uuid4()))
    reject('revoked owner cannot delete project','select public.delete_project(%s,%s,%s,%s)',(b,'Roles B',1,uuid4()))
    reject('revoked owner cannot create group','select public.create_group(%s,%s,%s,%s,%s)',(b,'Test',[],1,uuid4()))
    reject('revoked owner cannot modify roles',role,(b,mb[1],1,1,uuid4(),'manager',True,False))
    db.execute('reset role')
    db.execute('drop function public.test_permission(uuid,text)')
