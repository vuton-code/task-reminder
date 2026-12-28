import { checkAccountPrivacy } from './account-privacy-core.mjs';
import { CheckStopped } from './session-replay-core.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function draftProjectId(hash) {
  const [root,area,id,section,...extra]=hash.split('/');
  if(root!=='#' || area!=='projects' || !uuid.test(id)) return;
  if(section===undefined || (['groups','settings','tasks'].includes(section) && !extra.length) ||
    (section==='tasks' && extra.length===1 && uuid.test(extra[0]))) return id;
}
function requireCheck(ok, message) {
  if (!ok) throw new CheckStopped(message);
}
export async function pilotSession({url,key,token,fetcher=fetch}) {
  // The existing profile check pins the destination and validates the current identity.
  const {profileId} = await checkAccountPrivacy({url,key,token,fetcher});
  async function rpc(name, body={}, expectDenied=false, expectedError) {
    const res=await fetcher(url+'/rest/v1/rpc/'+name,{
      method:'POST',headers:{apikey:key,Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(body),redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)
    });
    if(expectedError) {
      requireCheck(res.status===expectedError.status && (await res.json()).code===expectedError.code,
        name+' expected '+expectedError.code+' but received HTTP '+res.status+'. No pass recorded.');
      return;
    }
    if(expectDenied) {
      requireCheck(res.status===403 && (await res.json()).code==='42501',
        name+' did not return the expected permission denial. HTTP '+res.status+'.');
      return;
    }
    if(['cancel_invitation','change_member_role','remove_member','transfer_ownership','leave_project','delete_project'].includes(name) && [200,204].includes(res.status)) return;
    requireCheck(res.status===200, name+' returned HTTP '+res.status+'. No pass recorded.');
    const data=await res.json();
    if(name.startsWith('list_')) requireCheck(Array.isArray(data),'Unexpected list response.');
    return data;
  }
  return {rpc,profileId};
}

export async function checkProject({url,key,token,fetcher=fetch,projectId,invitationId,storage,groupMode,ownedId,confirmRemoval,confirmTransfer,confirmLeave,confirmGroupDeletion,confirmProjectDeletion,confirmCancellation}) {
  const {rpc,profileId}=await pilotSession({url,key,token,fetcher});
  const owner=projectId===undefined && !groupMode;
  if(owner) {
    const slot='pilot.isolation.request.'+profileId;
    let request=storage.getItem(slot);
    if(!request) { request=crypto.randomUUID(); storage.setItem(slot,request); }
    projectId=await rpc('create_project',{p_name:'Private isolation test',p_request_id:request});
  }
  requireCheck(typeof projectId==='string' && uuid.test(projectId),'Use the project ID from the owner browser.');
  const id=projectId.toLowerCase();
  const projects=await rpc('list_projects');
  const match=projects.filter(p=>p.id===id);
  const members=await rpc('list_members',{p_project_id:id});
  if(groupMode==='draftOutsider' || groupMode==='cancelOutsider') {
    requireCheck(uuid.test(invitationId) && !match.length && !members.length,
      'Check the test IDs and use the nonmember account.');
    const target={p_project_id:id,p_invitation_id:invitationId};
    if(groupMode==='cancelOutsider') {
      await rpc('cancel_invitation',target,true);
      return {cancelDenied:true};
    }
    await rpc('get_invitation_draft',target,true);
    // Authorization must precede validation. A null request ID prevents a stored draft.
    await rpc('create_invitation',{p_project_id:id,p_recipient_email:'draft-check@example.test',p_request_id:null},true);
    return {draftDenied:true};
  }
  if(groupMode==='draft' || groupMode==='wrongRecipient' || groupMode==='cancelOwner') {
    requireCheck(match.length===1 && match[0].name==='Task Test' && match[0].role==='owner' &&
      projects.filter(p=>p.name==='Task Test').length===1 && members.length===1 &&
      members[0].role==='owner' && uuid.test(members[0].membership_id),
      'Expected one Task Test project with only the signed-in owner.');
    // Dedicated Step 77 request ID, scoped by actor and operation even across browser restarts.
    const request={p_project_id:id,p_recipient_email:'draft-check@example.test',
      p_request_id:'7b563f34-f425-4c42-a2dc-15e97e7d0477'};
    const cancelling=groupMode==='cancelOwner';
    const target={p_project_id:id,p_invitation_id:invitationId};
    if(cancelling) requireCheck(uuid.test(invitationId),'Expected the synthetic invitation ID.');
    const first=cancelling ? await rpc('get_invitation_draft',target) : await rpc('create_invitation',request);
    requireCheck(uuid.test(first?.invitation_id) && first.project_name==='Task Test' &&
      first.recipient_email===request.p_recipient_email && /^[0-9a-f]{64}$/.test(first.token) &&
      Date.parse(first.expires_at)-Date.parse(first.created_at)===7*86400000,
      'Unexpected draft or lifetime. No pass recorded.');
    if(groupMode==='wrongRecipient' || cancelling) {
      const input={p_token:first.token};
      const preview=await rpc('preview_invitation',input);
      requireCheck(preview?.project_name===first.project_name && typeof first.inviter_name==='string' &&
        preview.inviter_name===first.inviter_name && Object.keys(preview).length===2,
        'Unexpected preview. No acceptance attempted.');
      if(cancelling) {
        requireCheck(first.invitation_id===invitationId && confirmCancellation?.()===true,'Cancellation stopped.');
        await rpc('cancel_invitation',target);
        await rpc('preview_invitation',input,true);
        await rpc('get_invitation_draft',target,true);
        const roster=await rpc('list_members',{p_project_id:id});
        requireCheck(roster.length===1 && roster[0].role==='owner' && roster[0].membership_id===members[0].membership_id,
          'Membership changed. No pass recorded.');
        return {ownerCancelled:true};
      }
      await rpc('accept_invitation',input,true);
    }
    const retry=groupMode==='draft' ? await rpc('create_invitation',request) : first;
    const reopened=await rpc('get_invitation_draft',{p_project_id:id,p_invitation_id:first.invitation_id});
    for(const result of [retry,reopened]) {
      requireCheck(['invitation_id','recipient_email','created_at','expires_at','token'].every(k=>result?.[k]===first[k]),
        'Draft changed on retry or reopen. No pass recorded.');
    }
    const after=await rpc('list_members',{p_project_id:id});
    requireCheck(after.length===1 && after[0].role==='owner' && after[0].membership_id===members[0].membership_id,
      'Membership changed. No pass recorded.');
    return groupMode==='wrongRecipient' ? {wrongRecipientDenied:true} : {draftVerified:true};
  }
  if(owner) {
    requireCheck(match.length===1 && match[0].role==='owner' && members.length===1 && members[0].role==='owner',
      'Expected a private project with exactly one owner. Do not continue.');
    return {id};
  }
  if(groupMode==='ownerAccess') {
    requireCheck(match.length===1 && match[0].name==='Private isolation test' && match[0].role==='owner' &&
      members.length===1 && members[0].role==='owner',
      'Expected access to the test project and its sole owner. Check account B and project A’s ID.');
    return {ownerAccess:true};
  }
  if(groupMode==='deletedAccess') {
    const keep=ownedId?.toLowerCase();
    const retained=rows=>rows.some(p=>p.id===keep && p.role==='owner' && p.name==='Private isolation test');
    requireCheck(uuid.test(keep) && keep!==id && retained(projects) && !match.length && !members.length &&
      !(await rpc('list_groups',{p_project_id:id})).length,'Check the original IDs A then B and the owner session.');
    // A missing project must fail authorization before validation. Invalid versions
    // and a nonexistent member also prevent changes if the project reappears.
    const guard=()=>({p_project_id:id,p_project_version:-1,p_request_id:crypto.randomUUID()});
    const target=()=>({...guard(),p_membership_id:crypto.randomUUID(),p_member_version:-1});
    await rpc('create_group',{...guard(),p_name:'',p_membership_ids:[]},true);
    await rpc('change_member_role',{...target(),p_role:'member',p_can_invite:false,p_can_assign:false},true);
    await rpc('transfer_ownership',target(),true);
    await rpc('remove_member',target(),true);
    await rpc('leave_project',guard(),true);
    const after=await rpc('list_projects');
    requireCheck(retained(after) && !after.some(p=>p.id===id),'Could not confirm project B access and project A absence.');
    return {deletedAccessDenied:true};
  }
  if(groupMode==='outsiderDeletion') {
    requireCheck(uuid.test(ownedId) && ownedId.toLowerCase()!==id,'Enter two distinct original project IDs.');
    const other=ownedId.toLowerCase();
    requireCheck(!match.length && !members.length && !projects.some(p=>p.id===other),
      'A project is visible. Check that you are in browser A. No deletion checks sent.');
    for(const pid of [id,other]) {
      if(pid!==id) requireCheck((await rpc('list_members',{p_project_id:pid})).length===0,'Unexpected member access.');
      requireCheck((await rpc('list_groups',{p_project_id:pid})).length===0,'Unexpected group access.');
    }
    // Both inputs are invalid. A non-owner must be rejected before either is validated.
    for(const pid of [id,other]) {
      await rpc('delete_project',{p_project_id:pid,p_confirmation:'',p_project_version:-1,
        p_request_id:crypto.randomUUID()},true);
    }
    await checkAccountPrivacy({url,key,token,fetcher});
    return {outsiderDeletionDenied:true};
  }
  if(groupMode==='deleteProjectA') {
    requireCheck(uuid.test(ownedId) && ownedId.toLowerCase()!==id,'Enter two different original IDs.');
    const keep=ownedId.toLowerCase(), a=match[0], b=projects.find(p=>p.id===keep);
    const name='Private isolation test';
    const valid=p=>p?.name===name && p.role==='owner' && Number.isSafeInteger(p.version);
    const sole=rows=>rows.length===1 && rows[0].role==='owner' && uuid.test(rows[0].membership_id);
    // A was created first and had role changes. B was untouched.
    requireCheck(projects.filter(p=>p.name===name).length===2 && match.length===1 && valid(a) && valid(b) &&
      a.version>1 && b.version===1 && Date.parse(a.created_at)<Date.parse(b.created_at),
      'Expected the older modified A and untouched B, in that order. No deletion sent.');
    const roster=pid=>rpc('list_members',{p_project_id:pid});
    const groups=pid=>rpc('list_groups',{p_project_id:pid});
    const retained=await roster(keep);
    requireCheck(sole(members) && sole(retained) && !(await groups(id)).length && !(await groups(keep)).length,
      'Unexpected membership or groups. No deletion sent.');
    const confirmation=confirmProjectDeletion?.(id,keep);
    requireCheck(confirmation===name,'Canceled or incorrect project name. No deletion sent.');
    const body={p_project_id:id,p_confirmation:confirmation,p_project_version:a.version,p_request_id:crypto.randomUUID()};
    await rpc('delete_project',body);
    await rpc('delete_project',body); // Repeat the identical request to verify receipt handling.
    const after=await rpc('list_projects'), saved=after.find(p=>p.id===keep), remaining=await roster(keep);
    requireCheck(!after.some(p=>p.id===id) && !(await roster(id)).length && !(await groups(id)).length &&
      valid(saved) && saved.version===b.version && sole(remaining) &&
      remaining[0].membership_id===retained[0].membership_id && !(await groups(keep)).length,
      'Deletion sent but verification incomplete. Check both projects before continuing.');
    return {projectADeleted:true};
  }
  if(groupMode==='deletionGuards') {
    requireCheck(uuid.test(ownedId) && ownedId.toLowerCase()!==id,'Use two distinct test project IDs.');
    const project=match[0], other=projects.find(p=>p.id===ownedId.toLowerCase());
    const testOwner=p=>p?.name==='Private isolation test' && p.role==='owner' && Number.isSafeInteger(p.version);
    requireCheck(match.length===1 && testOwner(project) && testOwner(other) && project.version>1 &&
      members.length===1 && members[0].role==='owner' && uuid.test(members[0].membership_id),
      'Check account B and enter the original project A ID first, then B.');
    // Blank cannot match a valid project name, even if version checking fails.
    const probe=(version,status,code)=>rpc('delete_project',{p_project_id:id,p_confirmation:'',
      p_project_version:version,p_request_id:crypto.randomUUID()},false,{status,code});
    await probe(project.version,400,'22023');
    await probe(project.version-1,409,'PT409');
    const after=await rpc('list_projects'), roster=await rpc('list_members',{p_project_id:id});
    requireCheck([project,other].every(before=>after.some(p=>p.id===before.id && testOwner(p) &&
      p.version===before.version)) && roster.length===1 && roster[0].role==='owner' &&
      roster[0].membership_id===members[0].membership_id,'Could not confirm both projects and the original owner.');
    return {deletionGuardsVerified:true};
  }
  if(groupMode==='groupGuards') {
    requireCheck(uuid.test(ownedId) && ownedId.toLowerCase()!==id,'Use two different project IDs.');
    const other=ownedId.toLowerCase(), project=match[0], second=projects.find(p=>p.id===other);
    const testOwner=p=>p?.name==='Private isolation test' && p.role==='owner' && Number.isSafeInteger(p.version);
    requireCheck(match.length===1 && testOwner(project) && testOwner(second) && project.version>1,
      'Use the original project A first, then project B, while signed in as B.');
    const peers=await rpc('list_members',{p_project_id:other});
    const soleOwner=rows=>rows.length===1 && rows[0].role==='owner' && uuid.test(rows[0].membership_id);
    requireCheck(soleOwner(members) && soleOwner(peers) && members[0].membership_id!==peers[0].membership_id,
      'Expected distinct owner memberships in the two test projects.');
    const groups=()=>rpc('list_groups',{p_project_id:id});
    requireCheck((await groups()).length===0,'Expected no remaining groups in project A.');
    const attempt=(mid,version,status,code)=>rpc('create_group',{p_project_id:id,p_name:'Group validation test',
      p_membership_ids:[mid],p_project_version:version,p_request_id:crypto.randomUUID()},false,{status,code});
    await attempt(peers[0].membership_id,project.version,400,'22023');
    await attempt(members[0].membership_id,project.version-1,409,'PT409');
    const after=await rpc('list_projects');
    requireCheck((await groups()).length===0 && [project,second].every(before=>after.some(p=>
      p.id===before.id && testOwner(p) && p.version===before.version)),
      'A group appeared or a project changed during the checks.');
    return {guardsVerified:true};
  }
  if(groupMode==='directWrites' || groupMode==='directReads') {
    const reading=groupMode==='directReads';
    requireCheck(match.length===1 && match[0].name==='Private isolation test' && match[0].role==='owner' &&
      members.length===1 && members[0].role==='owner','Expected the sole owner of the test project.');
    // An explicit NULL primary key cannot be inserted. The other requests match no rows.
    for(const table of ['projects','memberships','groups','group_memberships','tasks']) {
      const column=table==='group_memberships'?'group_id':'id';
      if(reading) {
        // Require an explicit denial without requesting any records.
        const res=await fetcher(url+'/rest/v1/'+table+'?select='+column+'&limit=0',{
          method:'GET',headers:{apikey:key,Authorization:'Bearer '+token},
          redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)
        });
        requireCheck(res.status===403 && (await res.json()).code==='42501',
          table+' read did not return the expected permission denial. HTTP '+res.status+'.');
        continue;
      }
      for(const method of ['POST','PATCH','DELETE']) {
        const filter=method==='POST'?'':'?'+column+'=is.null';
        const res=await fetcher(url+'/rest/v1/'+table+filter,{
          method,headers:{apikey:key,Authorization:'Bearer '+token,'Content-Type':'application/json'},
          ...(method==='DELETE'?{}:{body:JSON.stringify({[column]:null})}),
          redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)
        });
        requireCheck(res.status===403 && (await res.json()).code==='42501',
          table+' '+method+' did not return the expected permission denial. HTTP '+res.status+'.');
      }
    }
    return reading ? {readsDenied:true} : {writesDenied:true};
  }
  const roles={
    member:['member',false,false], manager:['manager',true,false],
    assignment:['manager',false,true], noGrants:['manager',false,false], bothGrants:['manager',true,true]
  };
  const matches=(row,key)=>{
    const [role,invite,assign]=roles[key];
    return row.role===role && row.can_invite===invite && row.can_assign===assign;
  };
  if(groupMode==='editGroup' || groupMode==='deleteTestGroup') {
    const deleting=groupMode==='deleteTestGroup';
    const project=match[0], member=members[0];
    requireCheck(match.length===1 && project.name==='Private isolation test' && project.role==='owner' &&
      Number.isSafeInteger(project.version) && members.length===1 && member.role==='owner' && uuid.test(member.membership_id),
      'Expected the sole owner of project A.');
    const list=()=>rpc('list_groups',{p_project_id:id});
    const groups=await list(), group=groups[0], name='Group privacy test updated';
    const updated=g=>g?.name===name && Array.isArray(g.membership_ids) &&
      g.membership_ids.length===1 && g.membership_ids[0]===member.membership_id;
    requireCheck(groups.length===1 && uuid.test(group.id) && Number.isSafeInteger(group.version) &&
      (updated(group) || (!deleting && group.name==='Group privacy test' && Array.isArray(group.membership_ids) && !group.membership_ids.length)),
      'Expected the empty test group in project A or its verified update.');
    if(deleting) {
      requireCheck(confirmGroupDeletion?.(id,name)===true,'Group deletion canceled. Nothing changed.');
      const deleted=await rpc('delete_group',{p_project_id:id,p_group_id:group.id,p_project_version:project.version,
        p_group_version:group.version,p_request_id:crypto.randomUUID()});
      requireCheck(deleted===group.id,'Unexpected deleted group ID.');
    } else if(!updated(group)) {
      const saved=await rpc('update_group',{p_project_id:id,p_group_id:group.id,p_name:name,
        p_membership_ids:[member.membership_id],p_project_version:project.version,p_group_version:group.version,
        p_request_id:crypto.randomUUID()});
      requireCheck(saved===group.id,'Unexpected group ID returned.');
    }
    const after=await list(), roster=await rpc('list_members',{p_project_id:id});
    const current=(await rpc('list_projects')).find(p=>p.id===id);
    requireCheck((deleting ? after.length===0 : after.length===1 && after[0].id===group.id && updated(after[0])) && current?.role==='owner' &&
      roster.length===1 && roster[0].membership_id===member.membership_id && roster[0].role==='owner',
      'Could not verify the group change and unchanged ownership.');
    return deleting ? {groupDeleted:true} : {groupEdited:true};
  }
  if(groupMode==='leaveTest' || groupMode==='verifyLeave') {
    const project=match[0];
    requireCheck(match.length===1 && project.name==='Private isolation test' && Number.isSafeInteger(project.version),
      'Check the original project A ID and your signed-in account.');
    const groups=await rpc('list_groups',{p_project_id:id});
    const testGroups=groups.filter(g=>g.name==='Group privacy test');
    requireCheck(testGroups.length===1 && Array.isArray(testGroups[0].membership_ids),'Expected the original test group.');
    const links=testGroups[0].membership_ids;
    if(groupMode==='verifyLeave') {
      requireCheck(project.role==='owner' && members.length===1 && members[0].role==='owner' && links.length===0 &&
        uuid.test(ownedId) && ownedId.toLowerCase()!==id && projects.some(p=>p.id===ownedId.toLowerCase() && p.role==='owner'),
        'Could not confirm sole ownership, group cleanup and retained project B.');
      return {leaveVerified:true};
    }
    const manager=members.find(m=>matches(m,'bothGrants'));
    requireCheck(matches(project,'bothGrants') && members.length===2 && members.some(m=>m.role==='owner') &&
      uuid.test(manager?.membership_id) && links.length===1 && links[0]===manager.membership_id,
      'Use the former owner account in browser A. Nothing changed.');
    requireCheck(confirmLeave?.(id)===true,'Leave canceled. Nothing changed.');
    await rpc('leave_project',{p_project_id:id,p_project_version:project.version,p_request_id:crypto.randomUUID()});
    const remaining=await rpc('list_projects');
    const roster=await rpc('list_members',{p_project_id:id});
    const visible=await rpc('list_groups',{p_project_id:id});
    await checkAccountPrivacy({url,key,token,fetcher});
    requireCheck(!remaining.some(p=>p.id===id) && !roster.length && !visible.length,
      'Could not confirm loss of access after leaving.');
    return {leftTest:true};
  }
  if(groupMode==='ownerLeaveCheck') {
    const project=match[0], ownerRow=members.find(m=>m.role==='owner');
    requireCheck(match.length===1 && project.name==='Private isolation test' && project.role==='owner' &&
      members.length===2 && uuid.test(ownerRow?.membership_id) && members.some(m=>matches(m,'bothGrants')),
      'Use browser B and the original ID of project A after transfer.');
    // Owner authorization runs before version validation. A version conflict is not a pass.
    await rpc('leave_project',{p_project_id:id,p_project_version:-1,p_request_id:crypto.randomUUID()},true);
    const after=(await rpc('list_projects')).find(p=>p.id===id);
    const roster=await rpc('list_members',{p_project_id:id});
    requireCheck(after?.role==='owner' && after.version===project.version && roster.length===2 &&
      roster.some(m=>m.membership_id===ownerRow.membership_id && m.role==='owner') &&
      roster.some(m=>matches(m,'bothGrants')), 'Could not verify ownership after the check.');
    return {ownerLeaveBlocked:true};
  }
  if(groupMode==='formerOwner') {
    const manager=members.find(m=>matches(m,'bothGrants'));
    requireCheck(match.length===1 && match[0].name==='Private isolation test' && matches(match[0],'bothGrants')
      && members.length===2 && members.some(m=>m.role==='owner') && uuid.test(manager?.membership_id),
      'Expected the former owner in A with both manager permissions. Check the account and project ID.');
    // Versions are always positive. A version conflict instead of an authorization denial fails this test.
    const guard=()=>({p_project_id:id,p_project_version:-1,p_request_id:crypto.randomUUID()});
    const target=()=>({...guard(),p_membership_id:manager.membership_id,p_member_version:-1});
    await rpc('change_member_role',{...target(),p_role:'manager',p_can_invite:true,p_can_assign:true},true);
    await rpc('remove_member',target(),true);
    await rpc('transfer_ownership',target(),true);
    await rpc('create_group',{...guard(),p_name:'',p_membership_ids:[]},true);
    await rpc('delete_project',{...guard(),p_confirmation:''},true);
    await checkAccountPrivacy({url,key,token,fetcher});
    return {formerOwnerVerified:true};
  }
  if(groupMode==='transfer' || groupMode==='verifyTransfer') {
    const project=match[0], current=members.find(m=>m.role==='owner'), manager=members.find(m=>m.role==='manager');
    requireCheck(match.length===1 && project.name==='Private isolation test' && project.role==='owner' &&
      members.length===2 && uuid.test(current?.membership_id) && uuid.test(manager?.membership_id) &&
      current.membership_id!==manager.membership_id,'Expected the two-person test project with one owner and one manager.');
    if(groupMode==='verifyTransfer') {
      requireCheck(uuid.test(ownedId) && ownedId.toLowerCase()!==id &&
        projects.some(p=>p.id===ownedId.toLowerCase() && p.role==='owner') && matches(manager,'bothGrants'),
        'Could not confirm ownership of both projects and the former owner’s permissions.');
      const groups=await rpc('list_groups',{p_project_id:id});
      requireCheck(groups.some(g=>g.name==='Group privacy test' && g.membership_ids?.length===1 &&
        g.membership_ids[0]===manager.membership_id),'Original group membership could not be verified.');
      return {transferVerified:true};
    }
    requireCheck(matches(manager,'manager') && Number.isSafeInteger(project.version) &&
      Number.isSafeInteger(manager.version) && typeof manager.display_name==='string',
      'Expected the invitation-only manager from the promotion step. No transfer made.');
    requireCheck(confirmTransfer?.(manager.display_name,id)===true,'Transfer canceled. Nothing changed.');
    await rpc('transfer_ownership',{p_project_id:id,p_membership_id:manager.membership_id,
      p_project_version:project.version,p_member_version:manager.version,p_request_id:crypto.randomUUID()});
    const after=await rpc('list_members',{p_project_id:id});
    const mine=(await rpc('list_projects')).find(p=>p.id===id);
    requireCheck(after.length===2 && after.some(m=>m.membership_id===manager.membership_id && m.role==='owner') &&
      after.some(m=>m.membership_id===current.membership_id && matches(m,'bothGrants')) && mine && matches(mine,'bothGrants'),
      'Could not verify the transfer. Check both accounts before retrying.');
    return {transferred:true};
  }
  if(groupMode==='remove') {
    const project=match[0], ownerRow=members.find(m=>m.role==='owner'), target=members.find(m=>matches(m,'member'));
    requireCheck(match.length===1 && project.role==='owner' && project.name==='Private isolation test' &&
      members.length===2 && uuid.test(ownerRow?.membership_id) && uuid.test(target?.membership_id) &&
      ownerRow.membership_id!==target.membership_id && Number.isSafeInteger(project.version) &&
      Number.isSafeInteger(target.version) && typeof target.display_name==='string',
      'Expected your two-person test project with one regular member. Nothing changed.');
    requireCheck(confirmRemoval?.(target.display_name,id)===true,'Removal canceled. Nothing changed.');
    await rpc('remove_member',{p_project_id:id,p_membership_id:target.membership_id,
      p_project_version:project.version,p_member_version:target.version,p_request_id:crypto.randomUUID()});
    const after=await rpc('list_members',{p_project_id:id});
    requireCheck(after.length===1 && after[0].role==='owner' && after[0].membership_id===ownerRow.membership_id,
      'Could not confirm the remaining owner. Check the roster before retrying.');
    return {removed:true};
  }
  if(groupMode==='removedAccess') {
    requireCheck(uuid.test(ownedId) && ownedId.toLowerCase()!==id && projects.some(p=>p.id===ownedId.toLowerCase() && p.role==='owner'),
      'Check the two project IDs and browser B account.');
    const groups=await rpc('list_groups',{p_project_id:id});
    await checkAccountPrivacy({url,key,token,fetcher});
    requireCheck(!match.length && !members.length && !groups.length,'Project A data is still visible. Check the IDs and removal.');
    return {removedAccess:true};
  }
  const transition={
    promote:['member','manager','promotionVerified'],
    switchAssignment:['manager','assignment','switchVerified'],
    clearGrants:['assignment','noGrants','cleared'],
    grantBoth:['noGrants','bothGrants','bothSaved'],
    demote:['bothGrants','member','demoted']
  }[groupMode];
  if(transition) {
    const [before,desired,result]=transition;
    const [role,canInvite,canAssign]=roles[desired];
    const project=match[0], target=members.find(m=>m.role!=='owner');
    requireCheck(match.length===1 && project.role==='owner' && project.name==='Private isolation test' &&
      members.length===2 && members.filter(m=>m.role==='owner').length===1 &&
      uuid.test(target?.membership_id) && Number.isSafeInteger(project.version) && Number.isSafeInteger(target.version),
      'Use browser A and the two-person private test project.');
    if(!matches(target,desired)) {
      requireCheck(matches(target,before),
        'Unexpected starting permissions. No changes made.');
      await rpc('change_member_role',{p_project_id:id,p_membership_id:target.membership_id,
        p_project_version:project.version,p_member_version:target.version,p_request_id:crypto.randomUUID(),
        p_role:role,p_can_invite:canInvite,p_can_assign:canAssign});
    }
    const after=await rpc('list_members',{p_project_id:id});
    requireCheck(after.some(m=>m.membership_id===target.membership_id && matches(m,desired)),
      'Could not verify the saved permissions. Refresh and retry in browser A.');
    return {[result]:true};
  }
  if(Object.hasOwn(roles,groupMode)) {
    const both=groupMode==='bothGrants', noGrants=groupMode==='noGrants', assignment=groupMode==='assignment';
    requireCheck(uuid.test(ownedId) && ownedId.toLowerCase()!==id,'Enter different project IDs, A first and B second.');
    const regular=p=>matches(p,groupMode);
    requireCheck(match.length===1 && regular(match[0]),both?'Expected manager with both permissions in A.':noGrants?'Expected manager without delegated permissions in A.':assignment?'Expected assignment-only manager in A.':groupMode==='manager'?'Expected invitation-only manager in A.':'Expected regular membership without delegated permissions in A.');
    requireCheck(projects.some(p=>p.id===ownedId.toLowerCase() && p.role==='owner' && p.can_invite && p.can_assign),
      'Could not verify ownership of B. Check the second project ID.');
    const member=members.find(regular), ownerRow=members.find(m=>m.role==='owner');
    requireCheck(members.length===2 && uuid.test(member?.membership_id) && uuid.test(ownerRow?.membership_id),
      'Check the two project roles in A.');
    const groups=await rpc('list_groups',{p_project_id:id});
    requireCheck(groups.some(g=>g.name==='Group privacy test' && g.membership_ids?.length===1 &&
      g.membership_ids[0]===ownerRow.membership_id),'Could not verify the original owner-only group.');
    // All project versions are positive. Even if the permission check regresses,
    // these requests cannot pass version validation. A stale-version error fails the check.
    const guard={p_project_id:id,p_project_version:-1};
    await rpc('change_member_role',{...guard,p_request_id:crypto.randomUUID(),p_membership_id:member.membership_id,
      p_member_version:-1,p_role:'member',p_can_invite:false,p_can_assign:false},true);
    await rpc('create_group',{...guard,p_request_id:crypto.randomUUID(),p_name:'',p_membership_ids:[]},true);
    await checkAccountPrivacy({url,key,token,fetcher});
    if(both) return {bothVerified:true};
    if(noGrants) return {noGrantsVerified:true};
    return assignment?{assignmentVerified:true}:groupMode==='manager'?{managerVerified:true}:{memberVerified:true};
  }
  if(groupMode==='owner') {
    const project=match[0], member=members[0];
    requireCheck(match.length===1 && project.name==='Private isolation test' && project.role==='owner' &&
      members.length===1 && member.role==='owner' && uuid.test(member.membership_id) && Number.isInteger(project.version),
      'Enter the ID of your own single-member Private isolation test project.');
    const name='Group privacy test';
    const list=()=>rpc('list_groups',{p_project_id:id});
    let group=(await list()).find(g=>g.name===name);
    if(!group) {
      const created=await rpc('create_group',{p_project_id:id,p_name:name,p_membership_ids:[member.membership_id],
        p_project_version:project.version,p_request_id:crypto.randomUUID()});
      group=(await list()).find(g=>g.id===created && g.name===name);
    }
    requireCheck(group?.membership_ids?.length===1 && group.membership_ids[0]===member.membership_id,
      'Could not verify the owner in the test group.');
    return {groupVerified:true};
  }
  if(groupMode==='outsider') {
    const groups=await rpc('list_groups',{p_project_id:id});
    await checkAccountPrivacy({url,key,token,fetcher});
    return {groupsHidden:!match.length && !members.length && !groups.length};
  }
  // Reject failed or expired sessions rather than treating empty results as proof.
  await checkAccountPrivacy({url,key,token,fetcher});
  return {hidden:match.length===0,rosterHidden:members.length===0};
}
