import {draftProjectId} from './project-isolation-core.mjs';

const name='Manager Cancellation Test';
export async function inspectPendingReference(rpc,id,invitation,email){
  for(const value of [id,invitation])check(typeof value==='string'&&draftProjectId('#/projects/'+value)===value);
  const target={p_project_id:id,p_invitation_id:invitation};
  if(email===undefined){
    await rpc('get_invitation_draft',target,true);
    return true;
  }
  const draft=await rpc('get_invitation_draft',target);
  check(draft?.invitation_id===invitation&&draft.project_name==='Task Test'&&
    draft.recipient_email===email&&typeof draft.inviter_name==='string'&&
    /^[a-f0-9]{64}$/.test(draft.token)&&Date.parse(draft.expires_at)-Date.parse(draft.created_at)===604800000);
  const preview=await rpc('preview_invitation',{p_token:draft.token});
  check(preview?.project_name===draft.project_name&&preview.inviter_name===draft.inviter_name&&Object.keys(preview).length===2);
  return true;
}
export async function pendingDraft(rpc,id,email,approve){
  const counts=await taskTestCounts(rpc,id);
  check(counts.visible&&counts.members===1&&counts.groups===1&&counts.tasks===2);
  check(typeof email==='string'&&/^[^@\s]+@[^@\s]+$/.test(email)&&approve());
  const draft=await rpc('create_invitation',{p_project_id:id,p_recipient_email:email,p_request_id:crypto.randomUUID()});
  check(draft?.project_name==='Task Test'&&draft.recipient_email===email&&
    Date.parse(draft.expires_at)-Date.parse(draft.created_at)===604800000);
}
export async function taskTestCounts(rpc,id){
  check(typeof id==='string'&&draftProjectId('#/projects/'+id)===id);
  const projects=await rpc('list_projects');
  const matches=projects.filter(p=>p.id===id||p.name==='Task Test');
  check(matches.length===0||(matches.length===1&&matches[0].id===id&&
    matches[0].name==='Task Test'&&matches[0].role==='owner'));
  const counts={visible:matches.length===1};
  for(const key of ['members','groups','tasks']){
    const rows=await rpc('list_'+key,{p_project_id:id});
    check(Array.isArray(rows));
    counts[key]=rows.length;
  }
  return counts;
}
function check(ok) {
  if(!ok) throw new Error('Invitation check stopped');
}

export async function prepareDraft({rpc,profileId},id,email,storage) {
  const projects=await rpc('list_projects');
  const targets=projects.filter(p=>p.name===name);
  check(targets.length===1 && targets[0].id===id && targets[0].role==='owner');
  const members=await rpc('list_members',{p_project_id:id});
  check(members.length===1 && members[0].role==='owner');
  // Preserve the same request across ambiguous network failures in this tab.
  const slot='pilot.managerJoin.'+profileId+'.'+id;
  const request=storage.getItem(slot) || crypto.randomUUID();
  storage.setItem(slot,request);
  const draft=await rpc('create_invitation',{p_project_id:id,p_recipient_email:email,p_request_id:request});
  check(draft.project_name===name && draft.recipient_email===email &&
    /^[a-f0-9]{64}$/.test(draft.token) &&
    Date.parse(draft.expires_at)-Date.parse(draft.created_at)===604800000);
  return id+':'+draft.token;
}

export async function previewJoin(rpc,transfer,project=name) {
  check(project===name||project==='Task Test');
  const [id,token,...extra]=transfer.split(':');
  check(!extra.length && draftProjectId('#/projects/'+id)===id && /^[a-f0-9]{64}$/.test(token));
  const before=await rpc('list_projects');
  check(!before.some(p=>p.id===id || p.name===project));
  for(const list of ['list_members','list_groups','list_tasks']) {
    check((await rpc(list,{p_project_id:id})).length===0);
  }
  const preview=await rpc('preview_invitation',{p_token:token});
  check(preview.project_name===project && typeof preview.inviter_name==='string' &&
    Object.keys(preview).length===2);
  return {inviter:preview.inviter_name,async accept(currentRpc=rpc){
    const result=await currentRpc('accept_invitation',{p_token:token});
    check(result.project_id===id && result.membership_id);
    const after=await currentRpc('list_projects');
    check(after.length===before.length+1 && before.every(p=>after.some(q=>q.id===p.id && q.role===p.role &&
      q.membership_id===p.membership_id&&q.can_assign===p.can_assign&&q.can_invite===p.can_invite)));
    const regular=m=>m.role==='member' && m.can_invite===false && m.can_assign===false;
    check(after.some(p=>p.id===id && p.name===project && regular(p)));
    const roster=await currentRpc('list_members',{p_project_id:id});
    check(roster.length===2 && roster.some(m=>m.role==='owner') &&
      roster.some(m=>m.membership_id===result.membership_id && regular(m)));
  }};
}
