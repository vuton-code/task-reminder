import { TaskDate } from './TaskDate';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Project, Member } from './Workspace';
import { reminderInstant, reminderDisplay } from './reminderTime';
import './tasks.css';

export type Task = {
  id:string; title:string; description:string; status:'open'|'completed';
  assignee_id:string|null; reminder_at:string|null; created_at:string; assigned_at:string|null;
  creator_name:string; version:number; can_edit:boolean;
};
type Context = {client:SupabaseClient; project:Project; members:Member[]; zone:string; refresh:()=>Promise<void>};
type Props = Context & {tasks:Task[]|undefined; taskId?:string; missing:boolean};
type Action = 'create'|'edit'|'assign'|'complete';
type Editor = {action:Action; initial?:Task; projectVersion:number};
const labels={create:'New task',edit:'Edit task',assign:'Reassign task',complete:'Complete task'};
const saveLabels={create:'Save task',edit:'Save changes',assign:'Save assignment',complete:'Mark complete'};
function display(m:Member,people:Member[]) {
  return people.some(x=>x.membership_id!==m.membership_id&&x.display_name===m.display_name)
    ? m.display_name+' · '+m.membership_id.slice(-8) : m.display_name;
}
function assignee(task:Task,members:Member[]) {
  const member=members.find(m=>m.membership_id===task.assignee_id);
  return member?display(member,members):'Unassigned';
}
const mayAssign=(p:Project)=>p.role==='owner'||(p.role==='manager'&&p.can_assign);
function Bell(){
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M5 10a7 7 0 1 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7M10 20q2 3 4 0"/></svg>;
}
export function TaskScreen(props:Props){
  const {project,members,zone,tasks,taskId,missing,refresh}=props;
  const [editor,open]=useState<Editor>();
  const [notice,announce]=useState('');
  const [filter,select]=useState('all');
  const [query,search]=useState('');
  const base='#/projects/'+project.id+'/tasks';
  const current=tasks?.find(t=>t.id===taskId);
  const start=(action:Action,initial?:Task)=>{
    announce('');open({action,initial,projectVersion:project.version});
  };
  const finish=async (action:Action)=>{
    open(undefined);
    if(action==='create'){select('all');search('');}
    announce(action==='complete'?'Task completed.':action==='assign'?'Assignment updated.':'Task saved.');
    await refresh();
  };
  const visible=tasks?.filter(t=>(filter==='all'||t.status===filter)&&t.title.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b)=>Number(a.status==='completed')-Number(b.status==='completed'));
  return <section className="panel task-panel">
    {!tasks ? <>
      <h2>{missing?'Task setup pending':'Couldn’t load tasks'}</h2>
      <p role="alert">{missing?'The project database needs the task update before you can save work.':'Check your connection and project access, then try again.'}</p>
      <button className="secondary" onClick={()=>void refresh()}>Try again</button>
    </> : taskId ? <>
      <a href={base}>← All tasks</a>
      {!current ? <h2>Task unavailable</h2> : <>
        <div className="bar task-detail"><h2>{current.title}</h2><span className={'badge '+current.status}>{current.status==='open'?'Open':'Completed'}</span></div>
        {current.description && <p className="description">{current.description}</p>}
        <dl className="facts">
          <div><dt>Assigned to</dt><dd>{assignee(current,members)}</dd></div>
          <div><dt>Reminder</dt><dd>{current.status==='completed'?'Finished':current.reminder_at?<TaskDate value={current.reminder_at} zone={zone}/>:'None'}</dd></div>
          <div><dt>Assigned by</dt><dd>{current.creator_name}</dd></div>
          <div><dt>Created</dt><dd><TaskDate value={current.created_at} zone={zone}/></dd></div>
          {current.assigned_at&&<div><dt>Assigned</dt><dd><TaskDate value={current.assigned_at} zone={zone}/></dd></div>}
        </dl>
        {current.can_edit && current.status==='open' && <div className="actions">
          <button onClick={()=>start('complete',current)}>Mark complete</button>
          <button className="secondary" onClick={()=>start('edit',current)}>Edit task</button>
          {mayAssign(project)&&members.some(m=>m.membership_id!==current.assignee_id)&&
            <button className="secondary" onClick={()=>start('assign',current)}>Reassign task</button>}
        </div>}
      </>}
    </> : <>
      <div className="bar"><h2>Project tasks</h2><button onClick={()=>start('create')}><span aria-hidden="true">＋</span>New task</button></div>
      {tasks.length>0&&<div className="tools">
        <input type="search" aria-label="Search tasks" placeholder="Search tasks" value={query} onChange={e=>search(e.target.value)}/>
        <select aria-label="Filter by status" value={filter} onChange={e=>select(e.target.value)}>
          <option value="all">All tasks ({tasks.length})</option>
          <option value="open">Open ({tasks.filter(t=>t.status==='open').length})</option>
          <option value="completed">Completed ({tasks.filter(t=>t.status==='completed').length})</option>
        </select>
      </div>}
      {!visible?.length ? <p className="muted">{tasks.length?'No tasks match your filters.':'No tasks yet. Add a task to get started.'}</p> :
      <ul>{visible.map(t=><li className="task-row" key={t.id}>
        {t.can_edit&&t.status==='open' ? <button className="tick" aria-label={'Complete '+t.title} onClick={()=>start('complete',t)}/> :
          <span aria-hidden="true" className={'tick '+t.status}>{t.status==='completed'?'✓':''}</span>}
        <a href={base+'/'+t.id} className={'task-link '+t.status}>
          <span className="grow"><strong>{t.title}</strong><span className="muted">{assignee(t,members)}</span></span>
          {t.status==='open'&&t.reminder_at&&<span className="when"><Bell/><TaskDate value={t.reminder_at} zone={zone}/></span>}
          <span className={'badge '+t.status}>{t.status==='open'?'Open':'Completed'}</span>
        </a>
      </li>)}</ul>}
    </>}
    <p role="status">{notice}</p>
    {editor && <TaskDialog {...props} editor={editor} cancel={()=>open(undefined)} finish={finish}/>}
  </section>;
}

const supported = Intl.supportedValuesOf?.('timeZone') ?? [Intl.DateTimeFormat().resolvedOptions().timeZone];
function TaskDialog({client,project,members,zone,tasks,refresh,editor,cancel,finish}:Props & {
  editor:Editor;cancel:()=>void;finish:(a:Action)=>Promise<void>
}){
  const {action,initial}=editor;
  const [base,setBase]=useState(editor);
  const latest=tasks?.find(t=>t.id===initial?.id);
  const dialog=useRef<HTMLDialogElement>(null);
  const lock=useRef(false);
  const request=useRef({key:'',id:''});
  const [title,setTitle]=useState(initial?.title??'');
  const [description,describe]=useState(initial?.description??'');
  const [recipient,assign]=useState('');
  const [local,setLocal]=useState('');
  const [zoneInput,setZone]=useState(zone);
  const [original,setOriginal]=useState('');
  const [ready,setReady]=useState(!initial?.reminder_at||action!=='edit');
  const [options,repeat]=useState<{earlier:string;later:string}>();
  const [choice,choose]=useState<'earlier'|'later'>();
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState('');
  const [conflict,markConflict]=useState(false);
  const changesTime=action==='edit'||action==='create';
  const allowed=!!tasks && (!initial || (latest?.can_edit && latest.status==='open')) &&
    (!(action==='assign'||recipient)||mayAssign(project));
  const stale=base.projectVersion!==project.version || base.initial?.version!==latest?.version;
  const choices=members.filter(m=>action!=='assign'||m.membership_id!==latest?.assignee_id);
  const resetTime=(value:string)=>{setLocal(value);repeat(undefined);choose(undefined);fail('');};
  useEffect(()=>{
    const el=dialog.current!;
    const trigger=document.activeElement;
    el.showModal();
    el.querySelector<HTMLElement>(action==='complete'?'.cancel':'input:enabled,select:enabled')?.focus();
    return ()=>{el.close();if(trigger instanceof HTMLElement&&trigger.isConnected)trigger.focus();};
  },[action]);
  useEffect(()=>{
    if(!initial?.reminder_at||action!=='edit')return;
    let active=true;
    reminderDisplay(initial.reminder_at,zone).then(d=>{
      if(active){setOriginal(d.local);setLocal(d.local);setReady(true);}
    }).catch(()=>{if(active)fail('Could not read the saved reminder. Close and try again.');});
    return ()=>{active=false;};
  },[initial,zone,action]);
  useEffect(()=>{
    if(ready && action==='edit')dialog.current?.querySelector('input')?.focus();
  },[ready,action]);
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!ready||busy||lock.current||!allowed||stale||conflict)return;
    if(changesTime&&!title.trim()){fail('Enter a task title.');return;}
    if(recipient&&!choices.some(m=>m.membership_id===recipient)){fail('Choose a current project member.');return;}
    lock.current=true;setBusy(true);fail('');
    try{
      const args:Record<string,unknown>={p_project_id:project.id,p_project_version:base.projectVersion,
        p_task_id:initial?.id??null,p_task_version:base.initial?.version??null};
      if(changesTime){
        let instant:string|null=null;
        if(local){
          if(local===original&&zoneInput===zone&&initial?.reminder_at)instant=initial.reminder_at;
          else {
            const result=await reminderInstant(local,zoneInput,choice);
            if(result.kind==='skipped'){fail('The clock skips this time. Choose another time.');return;}
            if(result.kind==='repeated'){repeat(result);fail('This time occurs twice. Choose one occurrence.');return;}
            instant=result.instant;
          }
        }
        Object.assign(args,{p_title:title.trim(),p_description:description,p_reminder_at:instant,p_assignee_id:recipient||null});
      } else if(action==='assign'){
        if(!recipient){fail('Choose an assignee.');return;}
        args.p_assignee_id=recipient;
      }
      const operation=changesTime?'save_task':action==='assign'?'assign_task':'complete_task';
      const key=JSON.stringify(args);
      if(key!==request.current.key)request.current={key,id:crypto.randomUUID()};
      if(!dialog.current?.open)return;
      const {data,error}=await client.rpc(operation,{...args,p_request_id:request.current.id}).abortSignal(AbortSignal.timeout(15000));
      if(!dialog.current?.open)return;
      if(error?.code==='PT409'||error?.code==='42501'){
        markConflict(true);await refresh();return;
      }
      if(error||typeof data!=='string'){
        fail(error?.code==='22023'?'Check the task details and try again.':'Save not confirmed. Check your connection and retry.');return;
      }
      await finish(action);
    }catch(err){fail(err instanceof RangeError?'Check the date and time zone.':'Save not confirmed. Check your connection and retry.');}
    finally{lock.current=false;setBusy(false);}
  }
  useEffect(()=>{
    if(options&&!choice)dialog.current?.querySelector<HTMLInputElement>('input[type=radio]')?.focus();
    else if(error||conflict||stale)dialog.current?.querySelector<HTMLElement>('[role=alert]')?.scrollIntoView({block:'nearest'});
  },[options,choice,error,conflict,stale]);
  return <dialog className="task-dialog" aria-labelledby="task-heading" ref={dialog} onCancel={e=>{e.preventDefault();if(!busy)cancel();}}>
    <form onSubmit={submit}>
      <h2 id="task-heading">{labels[action]}</h2>
      <p className="muted">{project.name}</p>
      <fieldset disabled={!ready||busy} className="fields">
        {changesTime&&<label>Task title<input required maxLength={200} autoComplete="off" placeholder="What needs doing?" value={title} onChange={e=>setTitle(e.target.value)}/></label>}
        {(action==='assign'||action==='complete')&&<strong>{initial?.title}</strong>}
        {(action==='assign'||action==='create')&&<label>Assign to
          <select value={recipient} onChange={e=>assign(e.target.value)} required={action==='assign'} disabled={!mayAssign(project)}>
            <option value="">{action==='assign'?'Select a member':'Myself'}</option>
            {mayAssign(project)&&choices.map(m=><option key={m.membership_id} value={m.membership_id}>{display(m,members)}</option>)}
          </select></label>}
        {action==='complete'&&<p>This will finish the task and stop its reminder.</p>}
        {changesTime&&<>
          <div className="schedule">
            <label>Reminder <span className="muted">(optional)</span>
              <input type="datetime-local" value={local} onChange={e=>resetTime(e.target.value)}/>
            </label>
            <label>Time zone<select value={zoneInput} onChange={e=>{setZone(e.target.value);resetTime(local);}}>
              {[...new Set([zone,'UTC',...supported])].map(t=><option key={t} value={t}>{t.replaceAll('_',' ')}</option>)}
            </select></label>
            {local&&<button type="button" className="secondary" onClick={()=>resetTime('')}>Clear reminder</button>}
          </div>
          {options&&<fieldset className="choices"><legend>Which occurrence?</legend>
            {(['earlier','later'] as const).map(value=><label key={value}><input type="radio" name="occurrence"
              checked={choice===value} onChange={()=>{choose(value);fail('');}}/>{value==='earlier'?'First':'Second'} (UTC{options[value]})</label>)}
          </fieldset>}
          <label>Description <span className="muted">(optional)</span>
            <textarea rows={3} maxLength={10000} value={description} onChange={e=>describe(e.target.value)}/></label>
        </>}
      </fieldset>
      {error&&<p role="alert">{error}</p>}
      {!allowed ? <p role="alert">This action is unavailable. Check your access and the current task.</p> :
        (conflict||stale)&&<div className="review">
          <p role="alert">The project changed. Review the latest saved details before sending your changes.</p>
          {latest&&<><strong>{latest.title}</strong><p className="description">{latest.description}</p>
            <p>{assignee(latest,members)} · {latest.reminder_at?<TaskDate value={latest.reminder_at} zone={zone}/>:'No reminder'}</p></>}
          <button type="button" className="secondary" disabled={busy} onClick={()=>{
            setBase({action,initial:latest,projectVersion:project.version});markConflict(false);fail('');
          }}>Keep my draft</button>
        </div>}
      <div className="dialog-actions">
        <button type="button" className="secondary cancel" disabled={busy} onClick={cancel}>Cancel</button>
        <button type="submit" disabled={busy||!ready||!allowed||stale||conflict}>{busy?'Saving…':saveLabels[action]}</button>
      </div>
    </form>
  </dialog>;
}
