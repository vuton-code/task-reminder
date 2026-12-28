"""Run real RLS SQL in a fresh loopback-only PostgreSQL cluster; never use app .env.
Windows: .venv/Scripts/python ops/test_pilot_security.py
Linux/CI: PG_BIN=/path/to/postgres/bin python ops/test_pilot_security.py
This is an Auth schema contract fixture, not a live Google/Supabase test.
"""
from pathlib import Path
import json, os, socket, subprocess, tempfile, uuid
from concurrent.futures import ThreadPoolExecutor
import psycopg
from pilot_membership_checks import test_memberships
ROOT = Path(__file__).resolve().parents[1]
BIN = Path(os.environ.get('PG_BIN', ROOT / '.runtime/postgresql/pgsql/bin'))
SUFFIX = '.exe' if os.name == 'nt' else ''
FLAGS = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0

def require_disposable_cluster(db, data, port):
    # Check the server itself before any fixture, migration or destructive test.
    identity = db.execute("""
        select host(inet_server_addr()), inet_server_port(), current_database(), session_user,
               current_setting('listen_addresses'), current_setting('unix_socket_directories'),
               current_setting('data_directory')
    """).fetchone()
    if (identity is None or
            identity[:-1] != ('127.0.0.1', port, 'postgres', 'pilot_test_admin', '127.0.0.1', '') or
            Path(identity[-1]).resolve(strict=True) != data.resolve(strict=True)):
        raise RuntimeError('Refusing SQL outside the disposable pilot cluster')

def run():
    # libpq can route even an explicit host through PGHOSTADDR or a service file.
    if any(os.environ.get(key) for key in (
        'PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGSERVICE',
        'PGSERVICEFILE', 'PGOPTIONS', 'DATABASE_URL', 'SUPABASE_DB_URL',
    )):
        raise RuntimeError('Refusing inherited database settings for isolated tests')
    if not __debug__:
        raise RuntimeError('The SQL harness requires assertions enabled')
    with tempfile.TemporaryDirectory(prefix='pilot-security-') as tmp:
        data = Path(tmp) / 'data'
        def pg(name, *args):
            return subprocess.run([str(BIN / (name + SUFFIX)), *map(str,args)], check=True,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=FLAGS, timeout=40)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
        pg('initdb', '-D', data, '-U', 'pilot_test_admin', '--auth=trust', '--no-locale', '--encoding=UTF8')
        # The disposable runner may lack write access to the system socket directory.
        # All fixture connections use loopback TCP, so disable Unix sockets.
        with (data / 'postgresql.conf').open('a', encoding='utf-8') as config:
            config.write("\nunix_socket_directories = ''\n")
        pg('pg_ctl', '-D', data, '-l', Path(tmp)/'postgres.log', '-o', f'-h 127.0.0.1 -p {port}', '-w', 'start')
        try:
            with psycopg.connect(host='127.0.0.1',hostaddr='127.0.0.1',port=port,user='pilot_test_admin',dbname='postgres',autocommit=True,connect_timeout=5) as db:
                require_disposable_cluster(db, data, port)
                if db.execute("select to_regnamespace('auth'), to_regclass('public.profiles')").fetchone() != (None, None):
                    raise RuntimeError('Expected an empty pilot schema before fixtures')
                db.execute((ROOT/'supabase/tests/auth-fixture.sql').read_text())
                def release_check(name):
                    return db.execute((ROOT / 'supabase/checks' / name).read_text()).fetchone() == (True,)

                for migration in sorted((ROOT/'supabase/migrations').glob('*.sql')):
                    if migration.name == '202612270001_due_reminders.sql':
                        assert release_check('009_preflight.sql')
                        assert not release_check('009_postflight.sql')
                    db.execute(migration.read_text(encoding='utf-8'))
                    if migration.name.endswith('_auth_foundation.sql'):
                        assert all(db.execute((ROOT/'supabase/checks/before_projects.sql').read_text()).fetchone())
                assert release_check('009_postflight.sql')
                assert not release_check('009_preflight.sql')
                with db.transaction(force_rollback=True):
                    db.execute('grant execute on function public.get_due_reminders(timestamptz,uuid,integer) to anon')
                    assert not release_check('009_postflight.sql')
                assert release_check('009_postflight.sql')
                tests(db, data, port)
        finally:
            pg('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop')

def tests(db, data, port):
    require_disposable_cluster(db, data, port)
    passed = []
    def check(name, condition):
        assert condition, name
        passed.append(name)
    owner, other = str(uuid.uuid4()), str(uuid.uuid4())
    session, second, outsider_session = [str(uuid.uuid4()) for _ in range(3)]
    for user, email in [(owner,'owner@example.test'),(other,'other@example.test')]:
        db.execute('insert into auth.users(id,email,email_confirmed_at) values(%s,%s,now())',(user,email))
        db.execute('insert into auth.identities values(%s,%s,%s,%s)',(str(uuid.uuid4()),user,'google',json.dumps({'email':email,'email_verified':True,'sub':user,'full_name':'Fixture member'})))
    for sid,user in [(session,owner),(second,owner),(outsider_session,other)]: db.execute('insert into auth.sessions values(%s,%s,null)',(sid,user))
    def actor(user=owner,sid=session,method='oauth',role='authenticated'):
        db.execute('reset role')
        db.execute("select set_config('request.jwt.claims',%s,false)",(json.dumps({'sub':user,'session_id':sid,'amr':[{'method':method}]}),))
        db.execute('set role '+role)
    def denied(name, query, args=None):
        try: db.execute(query,args)
        except psycopg.errors.InsufficientPrivilege: passed.append(name)
        else: raise AssertionError(name)
    # Concurrent first visits must produce exactly one profile.
    def concurrent_bootstrap():
        with psycopg.connect(db.info.dsn, autocommit=True, connect_timeout=5) as worker:
            worker.execute("select set_config('request.jwt.claims',%s,false)",(json.dumps({'sub':owner,'session_id':session,'amr':[{'method':'oauth'}]}),))
            worker.execute('set role authenticated')
            return worker.execute('select (public.bootstrap_profile()).id').fetchone()[0]
    with ThreadPoolExecutor(max_workers=4) as pool:
        ids=list(pool.map(lambda _: concurrent_bootstrap(),range(4)))
    check('concurrent bootstrap creates one profile',len(set(ids))==1 and db.execute('select count(*) from public.profiles').fetchone()[0]==1)
    actor()
    first=db.execute('select (public.bootstrap_profile()).id').fetchone()[0]
    check('verified Google bootstrap',str(first)==owner)
    check('repeat bootstrap same identity',db.execute('select (public.bootstrap_profile()).id').fetchone()[0]==first)
    denied('direct profile insert blocked','insert into public.profiles values(%s,%s,%s,now())',(other,'Forged','UTC'))
    denied('direct profile update blocked',"update public.profiles set display_name='Forged'")
    denied('private session table unreadable','select * from private.revoked_sessions')
    denied('auth identity table unreadable','select * from auth.identities')
    actor(other,outsider_session);db.execute('select public.bootstrap_profile()')
    check('other profile is isolated',len(db.execute('select * from public.profiles').fetchall())==1)
    actor(owner,outsider_session)
    denied('session must belong to actor','select public.bootstrap_profile()')
    actor(sid='malformed-session')
    denied('malformed session denied','select public.bootstrap_profile()')
    actor(sid=None)
    denied('missing session denied','select public.bootstrap_profile()')
    actor(method='password')
    denied('password session denied despite Google identity','select public.bootstrap_profile()')
    actor(role='anon')
    denied('anonymous bootstrap denied','select public.bootstrap_profile()')
    denied('anonymous profile reads denied','select * from public.profiles')
    # Test database session lifetime independently of the API gateway's JWT expiry.
    db.execute('reset role')
    db.execute("update auth.sessions set not_after=now()-interval '1 second' where id=%s",(session,))
    actor()
    check('expired session hides profiles',db.execute('select id from public.profiles').fetchall()==[])
    denied('expired session cannot bootstrap','select public.bootstrap_profile()')
    denied('expired session cannot change preferences',"select public.update_preferences('No','UTC')")
    actor(sid=second)
    check('expiry isolated to one session',db.execute('select id from public.profiles').fetchall()==[(first,)])
    db.execute('reset role')
    db.execute("update auth.sessions set not_after=now()+interval '1 hour' where id=%s",(session,))
    actor()
    check('unexpired session remains valid',db.execute('select id from public.profiles').fetchall()==[(first,)])
    for method in ('otp','magiclink','anonymous'):
        actor(method=method)
        denied(method+' session denied','select public.bootstrap_profile()')
    db.execute('reset role')
    db.execute("insert into auth.identities values(%s,%s,'github','{}')",(str(uuid.uuid4()),owner))
    actor()
    denied('mixed providers denied','select public.bootstrap_profile()')
    db.execute('reset role')
    db.execute("delete from auth.identities where user_id=%s and provider='github'",(owner,))
    with db.transaction():
        db.execute('delete from auth.identities where user_id=%s',(owner,))
        db.execute("update auth.users set raw_user_meta_data=jsonb_build_object('provider','google','email_verified',true) where id=%s",(owner,))
        actor()
        check('editable metadata cannot replace missing identity',db.execute('select id from public.profiles').fetchall()==[])
        raise psycopg.Rollback()
    for label,statement,restore in [
      ('editable verification cannot authorize',"update auth.identities set identity_data=jsonb_set(identity_data,'{email_verified}','false') where user_id=%s", "update auth.identities set identity_data=jsonb_set(identity_data,'{email_verified}','true') where user_id=%s"),
      ('changed email denied',"update auth.users set email='changed@example.test' where id=%s", "update auth.users set email='owner@example.test' where id=%s"),
      ('unconfirmed email denied',"update auth.users set email_confirmed_at=null where id=%s", "update auth.users set email_confirmed_at=now() where id=%s"),
      ('non Google identity denied',"update auth.identities set provider='github' where user_id=%s", "update auth.identities set provider='google' where user_id=%s"),
      ('anonymous user denied',"update auth.users set is_anonymous=true where id=%s", "update auth.users set is_anonymous=false where id=%s")]:
        db.execute('reset role');db.execute(statement,(owner,))
        db.execute("update auth.users set raw_user_meta_data='{\"email_verified\":true,\"provider\":\"google\"}' where id=%s",(owner,))
        actor();denied(label,'select public.bootstrap_profile()')
        db.execute('reset role');db.execute(restore,(owner,))
    actor();db.execute("select public.update_preferences('New name','America/Los_Angeles')")
    check('bounded preference RPC works',db.execute('select display_name from public.profiles').fetchone()[0]=='New name')
    for name,tz in [('', 'UTC'),('x'*101,'UTC'),('Name','invented/timezone')]:
        try:db.execute('select public.update_preferences(%s,%s)',(name,tz))
        except psycopg.errors.InvalidParameterValue:passed.append('invalid preference rejected')
        else:raise AssertionError('invalid preference accepted')
    # Project fixtures exercise real policies as the browser role, with admin setup only for
    # transitions that do not yet have a membership management RPC.
    actor()
    check('new account starts empty',db.execute('select * from public.list_projects()').fetchall()==[])
    create='select public.create_project(%s,%s)'
    request=uuid.uuid4()
    def create_once(_):
        with psycopg.connect(db.info.dsn,autocommit=True,connect_timeout=5) as worker:
            worker.execute("select set_config('request.jwt.claims',%s,false)",(json.dumps({'sub':owner,'session_id':session,'amr':[{'method':'oauth'}]}),))
            worker.execute('set role authenticated')
            return worker.execute(create,('  Alpha  ',request)).fetchone()[0]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results=list(pool.map(create_once,range(4)))
    alpha=results[0]
    check('concurrent retries return one project',len(set(results))==1 and db.execute('select id,name,role,can_invite,can_assign from public.list_projects()').fetchall()==[(alpha,'Alpha','owner',True,True)])
    members='select role from public.list_members(%s)'
    check('owner membership created atomically',db.execute(members,(alpha,)).fetchall()==[('owner',)])
    for title,key in [('Different',request),(' ',uuid.uuid4()),('x'*101,uuid.uuid4()),('Name',None)]:
        try: db.execute(create,(title,key))
        except psycopg.errors.InvalidParameterValue: passed.append('invalid project or conflicting retry denied')
        else: raise AssertionError('invalid project accepted')
    denied('direct project update denied',"update public.projects set name='Wrong'")
    denied('direct member change denied',"update public.memberships set role='manager'")
    denied('membership directory blocked','select * from public.memberships')
    denied('receipt access denied','select * from private.mutation_receipts')
    actor(role='anon')
    denied('anonymous project creation denied',create,('Anon',request))
    denied('anonymous project list denied','select public.list_projects()')
    denied('anonymous member list denied',members,(alpha,))
    actor(other,outsider_session)
    check('outsider list empty',db.execute('select * from public.list_projects()').fetchall()==[])
    check('outsider cannot list known project members',db.execute(members,(alpha,)).fetchall()==[])
    beta=db.execute(create,('Beta',request)).fetchone()[0]
    check('request IDs scoped to actor',beta!=alpha)
    db.execute('reset role')
    try: db.execute('update public.memberships set left_at=now() where project_id=%s',(alpha,))
    except psycopg.errors.ForeignKeyViolation: passed.append('owner cannot leave without transfer')
    else: raise AssertionError('ownerless project')
    try: db.execute('insert into public.memberships(project_id,user_id) values(%s,%s)',(alpha,owner))
    except psycopg.errors.UniqueViolation: passed.append('duplicate membership rejected')
    else: raise AssertionError('duplicate member')
    db.execute('insert into public.memberships(project_id,user_id) values(%s,%s)',(beta,owner))
    actor()
    check('owner in Alpha is regular member in Beta',dict(db.execute('select id,role from public.list_projects()').fetchall())=={alpha:'owner',beta:'member'})
    check('membership grants no delegation',db.execute('select can_invite,can_assign from public.list_projects() where id=%s',(beta,)).fetchone()==(False,False))
    check('current member can see roster',len(db.execute(members,(beta,)).fetchall())==2)
    from pilot_token_checks import check_tokens
    check_tokens(db, actor, check, denied, beta, owner, other, outsider_session)
    from pilot_draft_checks import check_drafts
    check_drafts(db, actor, check, denied, beta, owner, other, outsider_session)
    db.execute('reset role')
    db.execute('update public.memberships set left_at=now() where project_id=%s and user_id=%s',(beta,owner))
    actor()
    check('departed user loses project and roster',db.execute(members,(beta,)).fetchall()==[] and db.execute('select id from public.list_projects()').fetchall()==[(alpha,)])
    db.execute('reset role')
    db.execute('delete from public.projects where id=%s',(beta,))
    actor(other,outsider_session)
    denied('old retry cannot resurrect deleted project',create,('Beta',request))
    actor()
    db.execute('select public.end_current_session()'); db.execute('select public.end_current_session()')
    check('revoked JWT cannot read profile',db.execute('select * from public.profiles').fetchall()==[])
    check('revoked session hides projects',db.execute('select * from public.list_projects()').fetchall()==[])
    check('revoked session hides members',db.execute(members,(alpha,)).fetchall()==[])
    denied('revoked session cannot create projects',create,('Alpha',request))
    denied('revoked JWT cannot bootstrap','select public.bootstrap_profile()')
    denied('revoked JWT cannot mutate preferences',"select public.update_preferences('No','UTC')")
    actor(sid=second);check('second device remains active',db.execute('select (public.bootstrap_profile()).id').fetchone()[0]==first)
    db.execute('reset role');db.execute('delete from auth.sessions where id=%s',(second,))
    actor(sid=second);denied('Auth-deleted session denied','select public.bootstrap_profile()')
    db.execute('reset role')
    check('revocation table has RLS enabled',db.execute("select relrowsecurity from pg_class where oid='private.revoked_sessions'::regclass").fetchone()[0])
    # Prove default-deny RLS independently of the production privilege revocation.
    check('revocation fixture exists',db.execute('select count(*) from private.revoked_sessions').fetchone()[0]>0)
    db.execute('grant select on private.revoked_sessions to authenticated')
    actor(other,outsider_session)
    check('RLS hides revocations even with accidental read grant',db.execute('select * from private.revoked_sessions').fetchall()==[])
    db.execute('reset role')
    db.execute('revoke select on private.revoked_sessions from authenticated')
    check('no anonymous RPC grants',not db.execute("select has_function_privilege('anon','public.bootstrap_profile()','execute')").fetchone()[0])
    check('no direct authenticated writes',not db.execute("select has_table_privilege('authenticated','public.profiles','insert')").fetchone()[0])
    check('definer paths fixed',all(row[0]==['search_path=""'] for row in db.execute("select proconfig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and prosecdef").fetchall()))
    test_memberships(db, check)
    actor(other,outsider_session)
    denied('direct owner change blocked','update public.projects set owner_id=%s',(other,))
    denied('direct creator change blocked','update public.tasks set created_by=%s',(other,))
    denied('direct identity change blocked','update auth.identities set identity_data=null')
    denied('direct task creation blocked',"insert into public.tasks default values")
    denied('direct invitation change blocked',"update private.invitations set status='cancelled'")
    db.execute('reset role')
    audit = (ROOT/'supabase/checks/acceptance_permissions.sql').read_text(encoding='utf-8')
    results = dict(db.execute(audit).fetchall())
    for label, ok in results.items():
        check('audit: '+label,ok)
    # WR-12: inspect the disposable cluster after all pilot migrations, never a hosted catalog.
    check('no pilot delivery extensions',db.execute("""
        select not exists (select from pg_extension where extname not in ('plpgsql','pgcrypto'))
    """).fetchone()[0])
    check('no scheduled job catalog or delivery queues',db.execute("""
        select to_regclass('cron.job') is null and not exists (
            select from pg_class c join pg_namespace n on n.oid=c.relnamespace
            where n.nspname in ('public','private') and c.relkind in ('r','p','f','v','m')
              and c.relname ~* '(outbox|dispatch|queue|delivery|notification)'
        )
    """).fetchone()[0])
    check('no pilot delivery triggers',db.execute("""
        select not exists (
            select from pg_trigger t join pg_class c on c.oid=t.tgrelid
            join pg_namespace n on n.oid=c.relnamespace
            where n.nspname in ('public','private') and not t.tgisinternal
        )
    """).fetchone()[0])
    check('no scheduled or outbound calls in pilot functions',db.execute("""
        select not exists (
            select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
            where n.nspname in ('public','private')
              and p.prosrc ~* '(cron[.]|net[.]http|http_request|pg_notify|pgmq[.]|send_?(mail|email|sms|push)|webhook|outbox)'
        )
    """).fetchone()[0])
    check('preflight detects applied migrations',db.execute(
        (ROOT/'supabase/checks/before_projects.sql').read_text()).fetchone()==(True,False,False,True))
    diagnostic = (ROOT/'supabase/checks/acceptance_routine_differences.sql').read_text(encoding='utf-8')
    with db.transaction():
        # Disposable cluster only. This fixture exercises catalog matching, not the hook body.
        db.execute("create role postgres superuser")
        db.execute("set role postgres")
        db.execute("""create function public.rls_auto_enable() returns event_trigger
            language plpgsql security definer set search_path=pg_catalog, pg_temp
            as $$ begin return; end $$""")
        db.execute("""create event trigger ensure_rls on ddl_command_end
            when tag in ('CREATE TABLE','CREATE TABLE AS','SELECT INTO')
            execute function public.rls_auto_enable()""")
        db.execute('reset role')
        check('reviewed event trigger recognized',dict(db.execute(audit).fetchall())==results)
        check('trigger diagnostic clean',not db.execute(diagnostic).fetchall())
        db.execute('alter function public.rls_auto_enable() set search_path=pg_catalog, public')
        check('unreviewed trigger path flagged',not all(dict(db.execute(audit).fetchall()).values()))
        check('diagnostic flags unexpected trigger path',len(db.execute(diagnostic).fetchall())==1)
        db.execute('alter function public.rls_auto_enable() set search_path=pg_catalog')
        check('hosted trigger path recognized',dict(db.execute(audit).fetchall())==results)
        check('hosted trigger diagnostic clean',not db.execute(diagnostic).fetchall())
        with db.transaction():
            db.execute('alter function public.bootstrap_profile() set search_path=pg_catalog')
            check('RPCs still require empty path',not all(dict(db.execute(audit).fetchall()).values()))
            raise psycopg.Rollback()
        db.execute("create function public.rls_auto_enable(text) returns int language sql as $$select 1$$")
        check('ordinary overload still flagged',not all(dict(db.execute(audit).fetchall()).values()))
        check('diagnostic finds overload',len(db.execute(diagnostic).fetchall())==1)
        db.execute("drop function public.rls_auto_enable(text)")
        db.execute("alter event trigger ensure_rls disable")
        check('disabled hook flagged',not all(dict(db.execute(audit).fetchall()).values()))
        raise psycopg.Rollback()
    # Deliberately simulate permission drift in transactions rolled back on this fixture only.
    for label, statement in [
        ('column grant','grant update(owner_id) on public.projects to authenticated'),
        ('public table grant','grant select on private.invitations to public'),
        ('RLS disabled','alter table public.tasks disable row level security'),
        ('weakened profile policy','alter policy profile_read_self on public.profiles using (id=(select private.verified_actor()) or true)'),
        ('broad policy','create policy accidental_read on public.groups for select using(true)'),
        ('unreviewed view','create view public.fixture_view as select * from public.tasks'),
        ('unreviewed sequence','create sequence public.fixture_seq'),
        ('helper execution','grant execute on function private.require_manager_permission(uuid,text) to authenticated'),
        ('new overload','create function public.list_projects(uuid) returns int language sql as $$ select 1 $$'),
        ('schema creation','grant create on schema private to authenticated'),
        ('missing preview grant','revoke execute on function public.preview_invitation(text) from anon'),
        ('public preview grant','grant execute on function public.preview_invitation(text) to public'),
        ('anonymous RPC','grant execute on function public.bootstrap_profile() to public'),
    ]:
        with db.transaction():
            db.execute(statement)
            check('audit detects '+label,any(not ok for _,ok in db.execute(audit).fetchall()))
            raise psycopg.Rollback()
    check('audit clean after isolated drift tests',dict(db.execute(audit).fetchall())==results)
    report=json.dumps({'passed':len(passed),'checks':passed,'scope':'isolated PostgreSQL with synthetic Auth contract; live Supabase pending'},indent=2)
    evidence=ROOT/'artifacts/pilot';evidence.mkdir(parents=True,exist_ok=True)
    (evidence/'database-security.json').write_text(report,encoding='utf-8')
    print(report)
if __name__=='__main__':run()
