import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Member, Project, Group } from './Workspace';
import { roles } from './projectRoles';

export type Action =
  | {kind:'create_project'|'create_group'|'leave_project'|'delete_project'}
  | {kind:'change_member_role'|'transfer_ownership'|'remove_member';member:Member}
  | {kind:'update_group'|'delete_group';group:Group};
const labels = {
  create_project:'New project',create_group:'New group',update_group:'Edit group',delete_group:'Delete group',
  change_member_role:'Manage member',remove_member:'Remove member',transfer_ownership:'Transfer ownership',
  leave_project:'Leave project',delete_project:'Delete project'
};
type Props = {client:SupabaseClient;project?:Project;members:Member[];action:Action;
  cancel:()=>void;done:(result:unknown)=>void;refresh:()=>void};

export function ProjectDialog({client,project,members,action,cancel,done,refresh}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [current,setCurrent]=useState(action);
  const kind=current.kind;
  const member='member' in current ? current.member : undefined;
  const group='group' in current ? current.group : undefined;
  const [manager,setManager]=useState(member?.role==='manager');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [conflict,setConflict]=useState(false);
  const request=useRef({key:'',id:''});
  const working=useRef(false);
  const destructive=['transfer_ownership','remove_member','delete_project','delete_group','leave_project'].includes(kind);
  const groupForm=kind==='create_group'||kind==='update_group';
  useEffect(()=>{
    const el=dialog.current!;
    const trigger=document.activeElement;
    el.showModal();
    return ()=>{el.close();if(trigger instanceof HTMLElement && trigger.isConnected)trigger.focus();};
  },[]);
  useEffect(()=>{
    dialog.current?.querySelector<HTMLElement>(destructive?'button.cancel':'input,select')?.focus();
  },[kind,destructive]);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(working.current || conflict)return;
    const values=new FormData(event.currentTarget);
    const name=String(values.get('name')??'').trim();
    if((kind==='create_project'||groupForm)&&!name){setError('Enter a name.');return;}
    if(kind==='delete_project' && values.get('confirmation')!==project?.name){
      setError('Type the project name exactly as shown.');return;
    }
    const args:Record<string,unknown>=project?{p_project_id:project.id,p_project_version:project.version}:{};
    if(member) Object.assign(args,{p_membership_id:member.membership_id,p_member_version:member.version});
    if(group) Object.assign(args,{p_group_id:group.id,p_group_version:group.version});
    if(kind==='create_project'||groupForm)args.p_name=name;
    if(groupForm)args.p_membership_ids=values.getAll('people');
    if(kind==='delete_project')args.p_confirmation=values.get('confirmation');
    if(kind==='change_member_role')Object.assign(args,{p_role:manager?'manager':'member',
      p_can_invite:manager&&values.has('invite'),p_can_assign:manager&&values.has('assign')});
    const key=JSON.stringify([kind,args]);
    if(request.current.key!==key)request.current={key,id:crypto.randomUUID()};
    working.current=true;setBusy(true);setError('');
    try {
      const {data,error}=await client.rpc(kind,{...args,p_request_id:request.current.id}).abortSignal(AbortSignal.timeout(15000));
      if(!dialog.current?.open)return;
      if(error){
        if(error.code==='PT409'||error.code==='42501'){
          setConflict(true);setError('This project or your access changed. Refresh before continuing.');
        } else if(error.code==='23505')setError('That name is already in use. Try another name.');
        else if(error.code==='22023')setError('Check the name and selected members, then try again.');
        else setError('Could not confirm the change. Check your connection and try again.');
      }else done(data);
    }catch{setError('Could not confirm the change. Check your connection and try again.');}
    finally{working.current=false;setBusy(false);}
  }
  const confirmLabel=kind==='create_project'?'Create project':kind==='create_group'?'Create group':destructive?labels[kind]:'Save changes';
  return <dialog ref={dialog} aria-labelledby="editor-title" onCancel={event=>{event.preventDefault();if(!busy)cancel();}}>
    <form onSubmit={submit} key={kind}>
      <h2 id="editor-title">{labels[kind]}</h2>
      {member && members.filter(m=>m.display_name===member.display_name).length>1 &&
        <p className="muted">Member ID · {member.membership_id.slice(-8)}</p>}
      <fieldset disabled={busy||conflict} className="fields">
        {(kind==='create_project'||groupForm)&&<label>{groupForm?'Group name':'Project name'}
          <input name="name" autoComplete="off" required maxLength={groupForm?80:100} defaultValue={group?.name}/></label>}
        {groupForm && <fieldset className="choices"><legend>Group members</legend>
          {members.map(m=><label key={m.membership_id}><input type="checkbox" name="people" value={m.membership_id}
            defaultChecked={group?.membership_ids.includes(m.membership_id)}/>{m.display_name} ({roles[m.role]})
            {members.filter(x=>x.display_name===m.display_name).length>1 && ' · ID '+m.membership_id.slice(-8)}</label>)}
        </fieldset>}
        {kind==='change_member_role' && member && <>
          <strong>{member.display_name}</strong>
          <label>Project role<select value={manager?'manager':'member'} onChange={e=>setManager(e.target.value==='manager')}>
            <option value="member">Member</option><option value="manager">Manager</option></select></label>
          {manager && <fieldset className="choices"><legend>Manager permissions</legend>
            <label><input name="invite" type="checkbox" defaultChecked={member.can_invite}/>Invite members</label>
            <label><input name="assign" type="checkbox" defaultChecked={member.can_assign}/>Assign tasks</label>
          </fieldset>}
          {member.role==='manager' && <button type="button" className="secondary" onClick={()=>{setError('');setCurrent({kind:'transfer_ownership',member});}}>Transfer ownership</button>}
          <button type="button" className="quiet-danger" onClick={()=>{setError('');setCurrent({kind:'remove_member',member});}}>Remove member</button>
        </>}
        {kind==='update_group' && group && <button type="button" className="quiet-danger" onClick={()=>{setError('');setCurrent({kind:'delete_group',group});}}>Delete group</button>}
        {kind==='delete_group' && <p>Delete <strong>{group?.name}</strong>? Members and tasks stay in the project.</p>}
        {kind==='transfer_ownership' && <p>Make <strong>{member?.display_name}</strong> the owner of {project?.name}? You’ll become a manager with both permissions. Only the new owner can transfer it back.</p>}
        {kind==='remove_member' && <p>Remove <strong>{member?.display_name}</strong> from {project?.name}? They’ll lose access immediately and their tasks will become unassigned.</p>}
        {kind==='leave_project' && <p>Leave <strong>{project?.name}</strong>? Your tasks will become unassigned. You’ll need a new invitation to return.</p>}
        {kind==='delete_project' && <>
          <p>This permanently deletes the project, tasks, groups and invitations. This cannot be undone.</p>
          <p className="muted">Project ID · {project?.id}</p>
          <label>Type <strong>{project?.name}</strong> to confirm<input autoComplete="off" name="confirmation" required/></label>
        </>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="dialog-actions">
        <button className="secondary cancel" type="button" disabled={busy} onClick={cancel}>Cancel</button>
        {conflict ? <button type="button" onClick={refresh}>Refresh project</button> :
          <button className={destructive?'danger':''} type="submit" disabled={busy}>{busy?'Saving…':confirmLabel}</button>}
      </div>
    </form>
  </dialog>;
}
