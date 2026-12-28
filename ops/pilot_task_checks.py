"""Task contract tests using the same disposable auth and membership fixtures."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4
import psycopg


def check_tasks(db, check, login, seed, run, reject, people):
    a, ids = seed('Task tests')
    b, other = seed('Second task project')
    save = 'select public.save_task(%s,%s,%s,%s,%s,%s,%s,%s,%s)'
    assign = 'select public.assign_task(%s,%s,%s,%s,%s,%s)'
    complete = 'select public.complete_task(%s,%s,%s,%s,%s)'
    read = 'select title,creator_name,created_at,version,can_edit,status from public.list_tasks(%s)'
    create = (a,None,1,None,uuid4(),ids[2],' First ','Details',None)
    db.execute('set role anon')
    reject('anonymous task list denied',read,(a,))
    reject('anonymous task save denied',save,create)
    login(3)
    reject('outsider task create denied',save,create)
    login(2)
    reject('member cannot create for another',save,create[:5]+(ids[0],)+create[6:])
    self_save = (b,None,1,None,uuid4(),None,'Own task',None,None)
    own = run(save,*self_save)[0][0]
    db.execute('reset role')
    check('self assignment uses current membership despite matching names',run(
        'select created_by,assignee_id from public.tasks where id=%s',own)==[(people[2][0],other[2])])
    login(2)
    reject('blank title blocked',save,create[:6]+('   ',None,None),'22023')
    reject('creator parameter unavailable',save[:-1]+',%s)',create+(people[0][0],),'42883')

    def race(queries):
        barrier = Barrier(2)
        def submit(args):
            with psycopg.connect(db.info.dsn,autocommit=True,connect_timeout=5) as conn:
                login(2,conn)
                conn.execute("set statement_timeout='8s'")
                barrier.wait(timeout=5)
                try:
                    return conn.execute(save,args).fetchone()[0]
                except psycopg.Error as exc:
                    if exc.sqlstate!='PT409':
                        raise
                    return None
        with ThreadPoolExecutor(max_workers=2) as pool:
            return list(pool.map(submit,queries))

    tid, retry = race([create,create])
    check('concurrent identical saves create one task',tid and tid==retry and len(run(read,a))==1)
    reject('conflicting save retry',save,create[:6]+('Different',None,None),'22023')
    initial = run(read,a)[0]
    check('self task persisted and editable',initial[0]=='First' and initial[4])
    login(3)
    check('outsider cannot read task',run(read,a)==[])
    login(1)
    check('member reads but cannot edit peer task',not run(read,a)[0][4])
    reject('member completion denied',complete,(a,tid,2,1,uuid4()))
    reject('peer edit denied',save,(a,tid,2,1,uuid4(),None,'Peer',None,None))
    login(2)
    reject('member reassignment denied',assign,(a,tid,2,1,uuid4(),ids[1]))
    reject('edit cannot smuggle reassignment',save,(a,tid,2,1,uuid4(),ids[1],'X',None,None),'22023')
    reject('stale project version',complete,(a,tid,1,1,uuid4()),'PT409')
    reject('stale task version',complete,(a,tid,2,2,uuid4()),'PT409')
    edits=[(a,tid,2,1,uuid4(),None,title,'New','2030-01-02T03:04:00Z') for title in ['One','Two']]
    outcomes=race(edits)
    check('two competing edits have one winner',outcomes.count(tid)==1 and outcomes.count(None)==1)
    check('winning edit retries without mutation',run(save,*edits[outcomes.index(tid)])==[(tid,)])
    login(0)
    reject('foreign task blocked',complete,(b,tid,1,2,uuid4()))
    reject('foreign assignee blocked',assign,(a,tid,3,2,uuid4(),other[1]))
    reject('foreign assignee on create blocked',save,(a,None,3,None,uuid4(),other[1],'X',None,None))
    role='select public.change_member_role(%s,%s,%s,%s,%s,%s,%s,%s)'
    run(role,a,ids[1],3,1,uuid4(),'manager',True,False)
    login(1)
    reject('invite grant cannot assign',assign,(a,tid,4,2,uuid4(),ids[0]))
    login(0)
    run(role,a,ids[1],4,2,uuid4(),'manager',False,True)
    login(1)
    change=(a,tid,5,2,uuid4(),ids[0])
    check('manager assignment and retry',run(assign,*change)==run(assign,*change)==[(tid,)])
    login(2)
    reject('old assignee cannot edit',save,(a,tid,6,3,uuid4(),None,'X',None,None))
    login(0)
    run(role,a,ids[1],6,3,uuid4(),'manager',False,False)
    login(1)
    reject('grant revocation blocks replay',assign,change)
    login(0)
    done=(a,tid,7,3,uuid4())
    check('completion retry safe',run(complete,*done)==run(complete,*done)==[(tid,)])
    reject('completed task cannot be overwritten',save,(a,tid,8,4,uuid4(),None,'X',None,None),'PT409')
    check('completed state and immutable creation time',run(read,a)[0][2:]==(initial[2],4,False,'completed'))
    extra=run(save,a,None,8,None,uuid4(),ids[2],'Follow up',None,None)[0][0]
    login(2)
    run('select public.leave_project(%s,%s,%s)',a,9,uuid4())
    check('departed viewer loses tasks',run(read,a)==[])
    login(0)
    reject('departed assignee rejected',assign,(a,extra,10,2,uuid4(),ids[2]))
    run(assign,a,extra,10,2,uuid4(),ids[1])
    login(1)
    run(complete,a,extra,11,3,uuid4())
    db.execute('reset role')
    check('creator and schedule generations preserved',run(
        'select created_by,schedule_generation,assignment_generation from public.tasks where id=%s',tid)
        ==[(people[2][0],3,2)])
    login(0)
    return a
