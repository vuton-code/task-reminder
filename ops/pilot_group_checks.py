"""Group and deletion tests using the membership suite's disposable accounts."""
from uuid import uuid4
from threading import Barrier
from concurrent.futures import ThreadPoolExecutor
import psycopg


def check_groups(db, check, login, seed, run, reject, people):
    a, ma = seed('Delete Me')
    b, mb = seed('Keep Me')
    create = 'select public.create_group(%s,%s,%s,%s,%s)'
    edit = 'select public.update_group(%s,%s,%s,%s,%s,%s,%s)'
    drop = 'select public.delete_group(%s,%s,%s,%s,%s)'
    delete = 'select public.delete_project(%s,%s,%s,%s)'
    groups = 'select id,name,version,membership_ids from public.list_groups(%s)'
    role = 'select public.change_member_role(%s,%s,%s,%s,%s,%s,%s,%s)'
    transfer = 'select public.transfer_ownership(%s,%s,%s,%s,%s)'
    login(0)
    run(role,a,ma[1],1,1,uuid4(),'manager',True,True)
    initial=(a,'  Design  ',[ma[2]],2,uuid4())
    g=run(create,*initial)[0][0]
    check('safe group creation retry',run(create,*initial)==[(g,)])
    check('group name trimmed',run(groups,a)==[(g,'Design',1,[ma[2]])])
    reject('duplicate group name',create,(a,'DESIGN',[],3,uuid4()),'23505')
    h=run(create,b,'Design',mb,1,uuid4())[0][0]
    reject('wrong project group',drop,(a,h,3,1,uuid4()))
    reject('wrong project edit',edit,(a,h,'Team',[],3,1,uuid4()))
    reject('stale group version',edit,(a,g,'Team',[],3,0,uuid4()),'PT409')
    reject('stale project version',drop,(a,g,2,1,uuid4()),'PT409')
    for name,ids in [(' ',[]),('x'*81,[]),('Test',[mb[1]]),('Test',[ma[0],ma[0]]),('Test',None)]:
        reject('invalid group rejected',create,(a,name,ids,3,uuid4()),'22023')
    reject('cross-project add rolls back name',edit,(a,g,'Changed',[mb[0]],3,1,uuid4()),'22023')
    check('invalid edit has no side effects',run(groups,a)==[(g,'Design',1,[ma[2]])])
    for who in [1,2,3]:
        login(who)
        check('group visibility requires current membership',len(run(groups,a))==(1 if who!=3 else 0))
        reject('only owner creates',create,(a,'Other',[],3,uuid4()))
        reject('only owner edits',edit,(a,g,'Other',[],3,1,uuid4()))
        reject('only owner drops group',drop,(a,g,3,1,uuid4()))
        reject('only owner deletes project',delete,(a,'Delete Me',3,uuid4()))
        reject('raw group link access denied','select * from public.group_memberships',())
        reject('raw project delete denied','delete from public.projects where id=%s',(a,))
    login(2)
    for action in ['invite','assign']:
        reject('group grants no permissions','select public.test_permission(%s,%s)',(a,action))
    login(0)
    update=(a,g,'Engineering',[ma[0],ma[1]],3,1,uuid4())
    run(edit,*update)
    run(edit,*update)
    check('rename and replace once',run(groups,a)==[(g,'Engineering',2,sorted(ma[:2]))])
    extra=run(create,a,'Additional',[ma[1]],4,uuid4())[0][0]
    login(2)
    check('filter shows multiple groups',len(run('select id from public.list_groups(%s,%s)',a,ma[1]))==2)
    check('removed group link gone',not run('select id from public.list_groups(%s,%s)',a,ma[2]))
    db.execute('reset role')
    for pid,ids in [(a,ma),(b,mb)]:
        db.execute("""insert into public.tasks(project_id,title,created_by,assignee_id,assigned_at,reminder_at)
          values(%s,'Due task',%s,%s,now(),now())""",(pid,people[0][0],ids[1]))
        db.execute("""insert into private.invitations(project_id,inviter_id,recipient_email,token_digest,encrypted_token)
          values(%s,%s,'fixture@example.test',%s,%s)""",(pid,ids[0],uuid4().bytes+uuid4().bytes,b'fixture'))
    before=run('select count(*) from public.profiles')
    login(0)
    reject('invitation table private','select * from private.invitations',())
    removal=(a,g,5,2,uuid4())
    run(drop,*removal)
    run(drop,*removal)
    reject('retry cannot recreate deleted group',create,initial)
    check('unrelated group remains',run(groups,a)==[(extra,'Additional',1,[ma[1]])])
    check('deleting group keeps members',len(run('select * from public.list_members(%s)',a))==3)
    db.execute('reset role')
    check('deleting group keeps assigned task',run('select assignee_id from public.tasks where project_id=%s',a)==[(ma[1],)])
    db.execute('set role anon')
    reject('anonymous group reads blocked',groups,(a,))
    reject('anonymous project delete blocked',delete,(a,'Delete Me',6,uuid4()))
    login(0)
    for name in [None,'delete me','Delete Me ','','Keep Me']:
        reject('exact confirmation required',delete,(a,name,6,uuid4()),'22023')
    reject('stale confirmation rejected',delete,(a,'Delete Me',5,uuid4()),'PT409')
    run('select public.remove_member(%s,%s,%s,%s,%s)',a,ma[2],6,1,uuid4())
    reject('inactive member blocked',edit,(a,extra,'Additional',[ma[2]],7,1,uuid4()),'22023')
    login(2)
    check('departed member loses group visibility',not run(groups,a))
    login(0)
    run(transfer,a,ma[1],7,2,uuid4())
    reject('former owner blocked with current version',delete,(a,'Delete Me',8,uuid4()))
    reject('former owner cannot edit group',drop,(a,extra,8,1,uuid4()))
    login(1)
    confirmation=(a,'Delete Me',8,uuid4())
    run(delete,*confirmation)
    run(delete,*confirmation)
    reject('different retry blocked',delete,(a,'Other',8,confirmation[-1]),'22023')
    reject('deleted project cannot accept new groups',create,(a,'Other',[],8,uuid4()))
    for i in [0,1,2]:
        login(i)
        check('old project links no longer resolve',not run(groups,a) and not run('select * from public.list_members(%s)',a)
              and not run('select id from public.list_projects() where id=%s',a))
        check('other project still visible',run(groups,b)==[(h,'Design',1,sorted(mb))])
    db.execute('reset role')
    for table in ('public.memberships','public.groups','public.group_memberships','public.tasks','private.invitations'):
        counts=dict(run(f'select project_id,count(*) from {table} where project_id in (%s,%s) group by project_id',a,b))
        expected=3 if table in ('public.memberships','public.group_memberships') else 1
        check('scoped cascade '+table,counts=={b:expected})
    check('accounts retained',run('select count(*) from public.profiles')==before)
    check('no pending invitation remains for deleted project',not run('select id from private.invitations where project_id=%s',a))

    # Either transfer or deletion can win the lock, never both.
    race, ids=seed('Race delete')
    login(0)
    run(role,race,ids[1],1,1,uuid4(),'manager',False,False)
    barrier=Barrier(2)
    def compete(request):
        query,args=request
        with psycopg.connect(db.info.dsn,autocommit=True,connect_timeout=5) as worker:
            login(0,worker)
            worker.execute("set statement_timeout='8s'")
            barrier.wait(timeout=5)
            try:
                worker.execute(query,args)
                return True
            except psycopg.Error as exc:
                if exc.sqlstate not in ('42501','PT409'): raise
                return False
    with ThreadPoolExecutor(max_workers=2) as pool:
        wins=list(pool.map(compete,[(transfer,(race,ids[1],2,2,uuid4())),(delete,(race,'Race delete',2,uuid4()))]))
    check('concurrent transfer and delete have one winner',sum(wins)==1)
    db.execute('reset role')
    check('race leaves new owner or removes project',run('select owner_id from public.projects where id=%s',race)==([(people[1][0],)] if wins[0] else []))
    login(0)
