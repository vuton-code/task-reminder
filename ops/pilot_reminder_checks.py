"""P032 contract checks in the disposable pilot cluster."""
from uuid import uuid4


def check_reminders(db, check, login, seed, run, reject, people):
    def expect_error(label, sql, args, code='42501'):
        db.execute('savepoint denied')
        reject(label, sql, args, code)
        db.execute('rollback to denied')
        db.execute('release denied')

    project, members = seed('Reminder boundaries')
    other, peers = seed('Reminder second project')
    query = 'select public.get_due_reminders(%s,%s,%s)'
    db.execute('set role anon')
    expect_error('anonymous reminders denied', query, (None, None, 2))
    db.execute('reset role')
    ids = sorted(uuid4() for _ in range(7))
    due = run("select statement_timestamp()-interval '1 day'")[0][0]
    insert = """insert into public.tasks
        (id,project_id,title,assignee_id,assigned_at,reminder_at,created_by,status)
        values (%s,%s,'Reminder test',%s,case when %s::uuid is null then null else now() end,%s,%s,%s)"""
    for i, task in enumerate(ids):
        pid, recipient = (other, peers[2]) if i == 1 else (project, members[2])
        if i == 5:
            recipient = None
        instant = [due, due, due, run("select now()+interval '1 day'")[0][0], None, due, due][i]
        db.execute(insert,( task, pid, recipient, recipient, instant, people[0][0],
            'completed' if i == 6 else 'open'))

    def page(cursor=None, size=2):
        return run(query, cursor and cursor['reminder_at'], cursor and cursor['id'], size)[0][0]

    for actor in (0, 1, 3):
        login(actor)
        check(f'non-assignee {actor} cannot see reminder fixtures',
              not {str(x) for x in ids}.intersection(row['id'] for row in page(size=100)['items']))
    login(2)
    for args in [(due,None,2),(None,ids[0],2),(None,None,0),(None,None,101),(None,None,None)]:
        expect_error('invalid reminder page rejected',query,args,'22023')
    expect_error('cannot request another actor reminders','select public.get_due_reminders(p_user_id=>%s)',(people[0][0],),'42883')
    first = page()
    cursor = first['next_cursor']
    check('cursor keeps exact time and last visible ID', cursor == {
        'reminder_at':first['items'][1]['reminder_at'],'id':str(ids[1])})
    last = page(cursor)
    rows = first['items'] + last['items']
    check('tied instants across projects, no future, null, unassigned or completed tasks',
          [r['id'] for r in rows] == list(map(str,ids[:3])) and last['next_cursor'] is None)
    check('exact page has no phantom continuation',page(size=3)['next_cursor'] is None)
    check('repeated page stable',page()['items']==first['items'])
    check('metadata and link',rows[0]['creator_name']=='Tester' and rows[0]['version']==1
          and rows[0]['link']==f'#/projects/{project}/tasks/{ids[0]}' and rows[0]['assigned_at']
          and rows[0]['created_at'] and first['server_time'])
    db.execute('reset role')
    db.execute("update public.tasks set version=2,title='Edited' where id=%s",(ids[0],))
    login(2)
    edited = page()['items'][0]
    check('title edit preserves occurrence',edited['version']==2 and edited['occurrence_key']==rows[0]['occurrence_key'])
    db.execute('reset role')
    db.execute('update public.tasks set schedule_generation=2,version=3 where id=%s',(ids[0],))
    login(2)
    check('new schedule replaces occurrence',page()['items'][0]['occurrence_key']!=edited['occurrence_key'])
    db.execute('reset role')
    db.execute('update public.tasks set assignee_id=%s,assignment_generation=2,version=4 where id=%s',(members[1],ids[0]))
    login(2)
    check('former assignee loses reminder',all(r['id']!=str(ids[0]) for r in page()['items']))
    login(1)
    check('new assignee sees new occurrence',any(r['id']==str(ids[0]) and r['occurrence_key'].endswith(':2:2')
          for r in page(size=100)['items']))
    db.execute('reset role')


def check_reminder_lifecycle(db, check, login, seed, run, reject):
    """Exercise the pilot RPCs, including access from an already authenticated session."""
    save = 'select public.save_task(%s,%s,%s,%s,%s,%s,%s,%s,%s)'
    assign = 'select public.assign_task(%s,%s,%s,%s,%s,%s)'
    complete = 'select public.complete_task(%s,%s,%s,%s,%s)'
    read = 'select id from public.list_tasks(%s)'
    past, future = run("select statement_timestamp()-interval '1 hour',statement_timestamp()+interval '1 day'")[0]

    def reminders(actor, pid):
        login(actor)
        feed = run('select public.get_due_reminders()')[0][0]
        return [row for row in feed['items'] if row['project_id'] == str(pid)]

    def create(pid, recipient, instant):
        login(0)
        return run(save, pid, None, 1, None, uuid4(), recipient, 'Lifecycle', None, instant)[0][0]

    pid, members = seed('Reminder lifecycle')
    task = create(pid, members[2], past)
    original, = reminders(2, pid)
    check('opening task preserves due entry', run(read,pid)==[(task,)] and reminders(2,pid)==[original])
    login(0)
    run('select public.change_member_role(%s,%s,2,1,%s,\'manager\',false,true)',pid,members[1],uuid4())
    check('manager sees task but no personal reminder', not reminders(1,pid) and run(read,pid)==[(task,)])
    run(assign,pid,task,3,1,uuid4(),members[1])
    moved, = reminders(1,pid)
    check('manager receives reminder with immutable creator and creation time',
          moved['occurrence_key']!=original['occurrence_key'] and
          (moved['creator_name'],moved['created_at'])==(original['creator_name'],original['created_at']))
    check('previous recipient retains project read only', not reminders(2,pid) and run(read,pid)==[(task,)])
    login(1)
    run(save,pid,task,4,2,uuid4(),None,'Lifecycle',None,future)
    check('rescheduling to future removes due occurrence',not reminders(1,pid))
    run(save,pid,task,5,3,uuid4(),None,'Lifecycle',None,past)
    restored, = reminders(1,pid)
    check('rescheduling back creates one distinct occurrence', restored['occurrence_key']!=moved['occurrence_key'])
    run(complete,pid,task,6,4,uuid4())
    check('completion after due removes reminder',not reminders(1,pid))

    for action in ('complete','remove','leave','delete','assign'):
        for when, instant in [('before',future),('after',past)]:
            title = f'Reminder {action} {when}'
            pid, members = seed(title)
            task = create(pid,members[2],instant)
            check(title+' initial eligibility',len(reminders(2,pid))==int(instant==past))
            login(2 if action=='leave' else 0)
            if action=='complete':
                run(complete,pid,task,2,1,uuid4())
            elif action=='remove':
                run('select public.remove_member(%s,%s,2,1,%s)',pid,members[2],uuid4())
            elif action=='leave':
                run('select public.leave_project(%s,2,%s)',pid,uuid4())
            elif action=='delete':
                run('select public.delete_project(%s,%s,2,%s)',pid,title,uuid4())
            else:
                run(assign,pid,task,2,1,uuid4(),members[1])
            if instant==future and action!='delete':
                # Advance the fixture deadline only, retaining actual RPC membership and status.
                db.execute('reset role')
                db.execute('update public.tasks set reminder_at=%s where id=%s',(past,task))
            check(title+' no obsolete reminder',not reminders(2,pid))
            if action in ('remove','leave','delete'):
                check(title+' direct task read empty',not run(read,pid))
                db.execute('savepoint old_link')
                reject(title+' former member cannot complete',complete,(pid,task,3,2,uuid4()))
                db.execute('rollback to old_link')
                db.execute('release old_link')
            if action=='assign':
                check(title+' current recipient only',[r['id'] for r in reminders(1,pid)]==[str(task)])
    login(2)
    run('select public.end_current_session()')
    reject('ended recipient session cannot replay reminder query','select public.get_due_reminders()',())
