import {Reminders, useReminders} from './Reminders';
import { Invitation } from './Invitation';
import { TaskScreen, type Task } from './TaskScreen';
import type { Profile } from './auth';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { safeRoute } from './routes';
import { ProjectDialog, type Action } from './ProjectDialog';
import './workspace.css';
import { roles } from './projectRoles';

export type Role = 'owner' | 'manager' | 'member';
type Access = {role: Role; can_invite: boolean; can_assign: boolean; version: number};
export type Project = Access & {id:string; name:string; created_at:string};
export type Member = Access & {membership_id:string; display_name:string};
export type Group = {id:string; name:string; version:number; membership_ids:string[]};
type Snapshot = {projects:Project[]; members:Member[]; groups:Group[];tasks?:Task[];missing:boolean};
const here = () => safeRoute(location.hash.slice(1));
const paths = {
  folder:'M3 7V5a2 2 0 0 1 2-2h5l3 4h6a2 2 0 0 1 2 2v1M3 7v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9H3',
  arrow:'M4 12h16m-7-7 7 7-7 7', plus:'M12 4v16M4 12h16',
  search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  people:'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM16 4a3.5 3.5 0 0 1 0 7m1 4q5 0 5 6',
  groups:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'
};
function Icon({name}:{name:keyof typeof paths}) {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}
function Badge({role}:{role:Role}) {
  return <span className={'badge '+role}>{roles[role]}</span>;
}
function permissions(m:Access) {
  if(m.role==='owner') return 'Full project access';
  const grants=[m.can_invite && 'Invite members',m.can_assign && 'Assign tasks'].filter(Boolean);
  return m.role==='manager' ? grants.join(' · ') || 'No delegated permissions' : 'Member access';
}

function Dashboard({projects,open}:{projects:Project[];open:(a:Action)=>void}) {
  const [query,search]=useState('');
  const [filter,choose]=useState('');
  const visible=projects.filter(p=>(!filter||filter===p.role)&&p.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="bar"><h1 tabIndex={-1}>My projects</h1>
      <button onClick={()=>open({kind:'create_project'})}><Icon name="plus"/>New project</button></div>
    {projects.length>0 && <div className="tools">
      <label className="search"><Icon name="search"/><input type="search" aria-label="Search projects" placeholder="Search projects" value={query} onChange={e=>search(e.target.value)}/></label>
      <select aria-label="Filter by role" value={filter} onChange={e=>choose(e.target.value)}>
        <option value="">All roles</option>{Object.entries(roles).map(([role,label])=><option key={role} value={role}>{label}</option>)}
      </select>
    </div>}
    {!visible.length ? <div className="empty"><Icon name="folder"/><h2>{projects.length?'No matching projects':'Create your first project'}</h2>
      <p>{projects.length?'Try another name or role.':'Select New project to get started.'}</p></div> :
    <ul className="project-grid">{visible.map(p=><li key={p.id}>
      <a className="project-card" href={'#/projects/'+p.id}>
        <div className={'cover tone'+(parseInt(p.id[0],16)%4)}><Icon name="folder"/></div>
        <div className="card-body"><h2>{p.name}</h2><Badge role={p.role}/>
          {projects.filter(x=>x.name===p.name).length>1 && <span className="muted">ID · {p.id.slice(-8)}</span>}
          <div className="card-meta">Created {new Date(p.created_at).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}<Icon name="arrow"/></div>
        </div>
      </a>
    </li>)}</ul>}
  </>;
}

function ProjectPage({p,data,section,open,children}:{children?:React.ReactNode;p:Project;data:Snapshot;section:string;open:(a:Action)=>void}) {
  const owner=p.role==='owner', root='#/projects/'+p.id;
  const {members,groups}=data;
  const names = new Map(members.map(m=>[m.membership_id,`${m.display_name} (${roles[m.role]})`]));
  return <>
    <nav aria-label="Breadcrumb"><a href="#/projects">My projects</a> <span aria-hidden="true"> / </span> <span aria-current="page">{p.name}</span></nav>
    <div className="bar"><h1 tabIndex={-1}>{p.name}</h1><Badge role={p.role}/></div>
    {p.role==='manager' && <p>Your permissions · {permissions(p)}</p>}
    <nav className="sections" aria-label="Project sections">
      <a href={root+'/tasks'} aria-current={section==='tasks'?'page':undefined}>Tasks</a>
      <a href={root} aria-current={section==='members'?'page':undefined}><Icon name="people"/>Members ({members.length})</a>
      <a href={root+'/groups'} aria-current={section==='groups'?'page':undefined}><Icon name="groups"/>Groups ({groups.length})</a>
      <a href={root+'/settings'} aria-current={section==='settings'?'page':undefined}>Settings</a>
    </nav>
    {children}
    {section==='members' && <section className="panel"><h2>Project members</h2>
      <ul>{members.map(m=><li className="person" key={m.membership_id}>
        <span className="initial" aria-hidden="true">{m.display_name.slice(0,1)}</span>
        <div className="grow"><strong>{m.display_name}</strong> <Badge role={m.role}/>
          <div className="muted">{permissions(m)}{members.filter(x=>x.display_name===m.display_name).length>1 && ' · ID '+m.membership_id.slice(-8)}</div>
        </div>
        {owner && m.role!=='owner' && <button className="secondary" aria-label={'Manage '+m.display_name} onClick={()=>open({kind:'change_member_role',member:m})}>Manage</button>}
      </li>)}</ul></section>}
    {section==='groups' && <section className="panel">
      <div className="bar"><h2>Project groups</h2>{owner && <button onClick={()=>open({kind:'create_group'})}><Icon name="plus"/>New group</button>}</div>
      <p className="muted">Groups organize people without changing their permissions.</p>
      {!groups.length && <p>No groups yet.</p>}
      <ul>{groups.map(g=><li key={g.id} className="person">
        <div className="grow"><strong>{g.name}</strong><div className="muted">{g.membership_ids.map(id=>names.get(id)??'Unknown member').join(', ')||'No members'}</div></div>
        {owner && <button className="secondary" aria-label={'Edit '+g.name} onClick={()=>open({kind:'update_group',group:g})}>Edit</button>}
      </li>)}</ul></section>}
    {section==='settings' && <section className="panel">
      <h2>{owner?'Project ownership':'Leave project'}</h2>
      <p>{owner?'To leave, transfer ownership to a manager from the Members section first.':'Leaving removes your access to this project and its groups.'}</p>
      <button className="danger" onClick={()=>open({kind:owner?'delete_project':'leave_project'})}>{owner?'Delete project':'Leave project'}</button>
    </section>}
  </>;
}

export function Workspace({client,revision}:{client:SupabaseClient;revision:Profile}) {
  const [route,setRoute]=useState(here);
  useEffect(()=>{
    const navigate=()=>setRoute(here());
    window.addEventListener('hashchange',navigate);
    return ()=>window.removeEventListener('hashchange',navigate);
  },[]);
  const reminders=useReminders(client,route==='/reminders');
  useLayoutEffect(()=>{
    if(route==='/reminders'){
      document.title='My reminders | Projects Management Hub';
      document.querySelector<HTMLElement>('.workspace h1')?.focus();
    }
  },[route]);
  if(route==='/reminders')return <main className="workspace"><Reminders {...reminders} zone={revision.timezone}/></main>;
  return <WorkspaceRoute reconcile={reminders.refresh} key={route} route={route} client={client} revision={revision}/>;
}

function WorkspaceRoute({client,revision,route,reconcile}:{reconcile:()=>void;client:SupabaseClient;revision:Profile;route:string}) {
  const [,area,id,section='members',taskId]=route.split('/');
  const [data,setData]=useState<Snapshot>();
  const [failed,fail]=useState(false);
  const [action,open]=useState<Action>();
  const [notice,announce]=useState('');
  const generation=useRef(0);
  const load=useCallback(async()=>{
    const seq=++generation.current;
    async function read<T,>(name:string,params:Record<string,string>={}):Promise<T[]> {
      const {data,error}=await client.rpc(name,params).abortSignal(AbortSignal.timeout(8000));
      if(error || !Array.isArray(data)) throw new Error('Cannot load projects');
      return data;
    }
    try {
      const projects=await read<Project>('list_projects');
      const active=area==='projects' && id && projects.some(p=>p.id===id);
      const args={p_project_id:id};
      const [members,groups]=active ? await Promise.all([read<Member>('list_members',args),read<Group>('list_groups',args)]) : [[],[]];
      const taskResult=active&&section==='tasks'
        ? await client.rpc('list_tasks',args).abortSignal(AbortSignal.timeout(8000))
        : null;
      if(seq!==generation.current)return;
      if(active && !members.some(m=>m.role==='owner')) throw new Error('Access changed');
      if(id && !active)open(undefined);
      setData({projects,members,groups,
        missing:taskResult?.error?.code==='PGRST202',
        tasks:Array.isArray(taskResult?.data) ? taskResult.data : undefined});
      fail(false);
    }catch{
      if(seq===generation.current){setData(undefined);fail(true);open(undefined);}
    }
  },[area,client,id,section]);
  useEffect(()=>{void load();return ()=>{generation.current++;};},[load,revision]);
  const project=data?.projects.find(p=>p.id===id);
  const title=project?.name??'My projects';
  useLayoutEffect(()=>{
    document.title=title+' | Projects Management Hub';
    document.querySelector<HTMLElement>('.workspace h1')?.focus();
  },[title,!!data,failed]);
  const previousVersion=useRef<number | undefined>(undefined);
  const edit=(next:Action)=>{previousVersion.current=project?.version;announce('');open(next);};
  const unavailable=area!=='projects'||(id && (!project||!['members','groups','settings','tasks'].includes(section)));
  const done=(result:unknown)=>{
    reconcile();
    if(here()!==route)return;
    open(undefined);
    if(action?.kind==='create_project' && typeof result==='string')location.hash='/projects/'+result;
    else if(action?.kind==='leave_project'||action?.kind==='delete_project')location.hash='/projects';
    else {announce('Changes saved.');void load();}
  };
  const stale=!!action && previousVersion.current!==project?.version;
  return <main className="workspace">
    <nav aria-label="Reminders"><a href="#/reminders">My reminders</a></nav>
    {failed ? <><h1 tabIndex={-1}>Couldn’t load projects</h1><p role="alert">Check your connection or project access.</p><button onClick={()=>void load()}>Try again</button></> :
      !data ? <p role="status">Loading projects…</p> :
      unavailable ? <><h1 tabIndex={-1}>Page unavailable</h1><p>This link is unavailable or you no longer have access.</p><a href="#/projects">Back to my projects</a></> :
      project ? <ProjectPage p={project} data={data} section={section} open={edit}>
        {section==='members' && (project.role==='owner' || (project.role==='manager' && project.can_invite)) && <section className="panel"><Invitation key={project.id} client={client} projectId={project.id} refresh={load}/></section>}
        {section==='tasks'&&<TaskScreen client={client} zone={revision.timezone} project={project} members={data.members}
          tasks={data.tasks} taskId={taskId} missing={data.missing} refresh={()=>{reconcile();return load();}}/>}
      </ProjectPage> :
      <Dashboard projects={data.projects} open={edit}/>}
    <p role="status">{notice}</p>
    {action && data && !unavailable && !stale && <ProjectDialog client={client} project={project} members={data.members} action={action}
      cancel={()=>open(undefined)} done={done} refresh={()=>{open(undefined);announce('Project changed. Review the latest details.');void load();}}/>}
    {stale && !unavailable && <p role="alert">Project changed. Reopen the form to review the latest details.</p>}
  </main>;
}
