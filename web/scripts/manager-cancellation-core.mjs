import {draftProjectId} from './project-isolation-core.mjs';

const project='Manager Cancellation Test';
const uuid=value=>typeof value==='string' && draftProjectId('#/projects/'+value)===value;
function check(ok){
  if(!ok)throw new Error('Manager cancellation check stopped');
}

// Only request and invitation IDs survive across steps. The draft stays in memory.
export async function runCancellation({rpc,profileId},id,action,storage,ui){
  const modes={
    createOwn:['own','manager'],cancelOwn:['own','manager'],
    createOwner:['owner','owner'],denyOwner:['owner','manager'],verifyOwner:['owner','owner'],
    createRevoked:['revoked','manager'],denyRevoked:['revoked','manager'],
    cleanupOwner:['owner','owner'],cleanupRevoked:['revoked','owner']
  };
  check(Object.hasOwn(modes,action) && uuid(id) && uuid(profileId));
  const [scenario,role]=modes[action];
  const enabled=action!=='denyRevoked' && action!=='cleanupRevoked';
  const address='cancel-'+scenario+'@example.test';
  const slot='pilot.cancel.'+profileId+'.'+id+'.'+scenario;
  const projectArg={p_project_id:id};
  async function roster(){
    const matches=(await rpc('list_projects')).filter(p=>p.name===project);
    const p=matches[0];
    check(matches.length===1 && p.id===id && p.role===role &&
      (role==='owner' || (p.can_invite===enabled && p.can_assign===false)));
    const members=await rpc('list_members',projectArg);
    const owner=members.find(m=>m.role==='owner');
    const manager=members.find(m=>m.role==='manager');
    check(members.length===2 && uuid(owner?.membership_id) && uuid(manager?.membership_id) &&
      owner.membership_id!==manager.membership_id && manager.can_invite===enabled && manager.can_assign===false);
    return owner.membership_id+':'+manager.membership_id;
  }
  const before=await roster();
  async function validate(draft){
    check(uuid(draft?.invitation_id) && draft.project_name===project &&
      draft.recipient_email===address && /^[a-f0-9]{64}$/.test(draft.token) &&
      Date.parse(draft.expires_at)-Date.parse(draft.created_at)===604800000);
    const preview=await rpc('preview_invitation',{p_token:draft.token});
    check(preview?.project_name===project && typeof draft.inviter_name==='string' &&
      preview.inviter_name===draft.inviter_name && Object.keys(preview).length===2);
  }
  let invitation=storage.getItem(slot);
  if(action.startsWith('create') && !invitation){
    const request=storage.getItem(slot+'.request') || crypto.randomUUID();
    check(uuid(request));
    if(!ui.confirm('Create '+address+' in '+project+' as '+role+'? No email will be sent.'))return;
    storage.setItem(slot+'.request',request);
    const draft=await rpc('create_invitation',{...projectArg,p_recipient_email:address,p_request_id:request});
    await validate(draft);
    invitation=draft.invitation_id;
    storage.setItem(slot,invitation);
  }
  if(action==='denyOwner' || action==='cleanupRevoked'){
    const pair=ui.readPair()?.trim().split(':');
    check(pair?.length===2 && pair[0]===id);
    invitation=pair[1];
  }
  check(uuid(invitation));
  const target={...projectArg,p_invitation_id:invitation};
  if(action.startsWith('deny')){
    // A private draft must also be unavailable. Require the exact 403/42501 response.
    await rpc('get_invitation_draft',target,true);
    if(!ui.confirm('Test denied cancellation of '+address+' in '+project+'?'))return;
    await rpc('cancel_invitation',target,true);
    check(await roster()===before);
    ui.report('Cancellation denied. Verify the pending invitation through Supabase.');
    return;
  }
  const draft=await rpc('get_invitation_draft',target);
  check(draft?.invitation_id===invitation);
  await validate(draft);
  if(action.startsWith('create') || action==='verifyOwner'){
    if(action==='createOwner'||action==='createRevoked')ui.sharePair(id+':'+invitation);
    ui.report('Pending draft and preview verified for '+address+'.');
    return;
  }
  if(!ui.confirm('Cancel only '+address+' in '+project+'? The link will stop working.'))return;
  await rpc('cancel_invitation',target);
  await rpc('preview_invitation',{p_token:draft.token},true);
  await rpc('get_invitation_draft',target,true);
  check(await roster()===before);
  ui.report('Cancelled. Preview and draft denied. Roster unchanged.');
}
