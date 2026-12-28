import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkProject, draftProjectId } from '../scripts/project-isolation-core.mjs';
const url='https://bsadzpxnfognmzrmpuga.supabase.co';
const sub=crypto.randomUUID(), id=crypto.randomUUID();
test('draft check uses project ID on project and task pages only',()=>{
 const root='#/projects/'+id;
 for(const path of ['', '/tasks', '/tasks/'+sub, '/groups', '/settings'])
   assert.equal(draftProjectId(root+path),id);
 for(const hash of ['','#/projects','#/invite/'+id,root+'/tasks/new',root+'/groups/'+sub,'#/projects/bad/tasks'])
   assert.equal(draftProjectId(hash),undefined);
});
const token='test.'+Buffer.from(JSON.stringify({iss:url+'/auth/v1',sub,exp:Date.now()/1000+3600})).toString('base64url')+'.fixture';
function fixture(visible, status=200) {
 const keys=[],data=new Map();
 const storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};
 const fetcher=async(path,opts)=>{
   assert.equal(opts.redirect,'error');
   if(path.endsWith('create_project')) keys.push(JSON.parse(opts.body).p_request_id);
   const body=path.includes('profiles?')?[{id:sub}]:path.endsWith('create_project')?id:visible?[{id,role:'owner'}]:[];
   return new Response(JSON.stringify(body),{status:path.endsWith('list_members')?status:200,headers:{date:new Date().toUTCString()}});
 };
 return {keys,args:{url,token,key:'fixture',fetcher,storage}};
}
test('owner retries use one request key',async()=>{
 const {keys,args}=fixture(true);
 assert.deepEqual(await checkProject(args),{id});await checkProject(args);
 assert.equal(keys.length,2);assert.equal(keys[0],keys[1]);
});
test('outsider reads only and detects disclosures',async()=>{
 for(const visible of [false,true]){
  const {keys,args}=fixture(visible);
  assert.deepEqual(await checkProject({...args,projectId:id}),{hidden:!visible,rosterHidden:!visible});
  assert.equal(keys.length,0);
 }
});
test('failed requests cannot count as isolation',async()=>{
 await assert.rejects(checkProject({...fixture(false,401).args,projectId:id}),/401/);
 await assert.rejects(checkProject({...fixture(false).args,projectId:''}),/project ID/);
});

test('owner creates one group, retries reuse it, outsider cannot create',async()=>{
 const {args}=fixture(true);
 const member=crypto.randomUUID(),group=crypto.randomUUID();
 let writes=0;
 const fetcher=async(path,opts)=>{
   if(path.includes('profiles?')) return args.fetcher(path,opts);
   const rpc=path.split('/').pop();
   const values={list_projects:[{id,role:'owner',name:'Private isolation test',version:1}],
    list_members:[{role:'owner',membership_id:member}],
    list_groups:writes?[{name:'Group privacy test',id:group,membership_ids:[member]}]:[]};
   if(rpc==='create_group'){
     assert.deepEqual(JSON.parse(opts.body).p_membership_ids,[member]);writes++;
     return Response.json(group);
   }
   return Response.json(values[rpc]);
 };
 for(let i=0;i<2;i++) assert.ok((await checkProject({...args,fetcher,projectId:id,groupMode:'owner'})).groupVerified);
 assert.equal(writes,1);
 await assert.rejects(checkProject({...fixture(false).args,projectId:id,groupMode:'owner'}),/own single-member/);
});
test('outsider detects a group disclosure even when project and roster are hidden',async()=>{
 const {args}=fixture(false);
 for(const leak of [true,false]){
  const fetcher=(path,opts)=>path.endsWith('list_groups')?Response.json(leak?[{id}]:[]):args.fetcher(path,opts);
  assert.equal((await checkProject({...args,fetcher,projectId:id,groupMode:'outsider'})).groupsHidden,!leak);
 }
});

function memberFixture({invite=false,status=403,role='member',assign=false}={}) {
 const {args}=fixture(false),ownedId=crypto.randomUUID();
 const owner=crypto.randomUUID(),member=crypto.randomUUID();
 const regular={role,can_invite:invite,can_assign:assign};
 const lists={
  list_projects:[{id,...regular},{id:ownedId,role:'owner',can_invite:true,can_assign:true}],
  list_members:[{membership_id:owner,role:'owner'},{membership_id:member,...regular}],
  list_groups:[{name:'Group privacy test',membership_ids:[owner]}]
 };
 const calls=[];
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  const op=path.split('/').pop();
  if(lists[op])return Response.json(lists[op]);
  const body=JSON.parse(opts.body);
  assert.equal(body.p_project_id,id);assert.equal(body.p_project_version,-1);
  calls.push(op);
  return Response.json({code:status===403?'42501':'PT409'},{status});
 };
 return {calls,input:{...args,fetcher,projectId:id,ownedId,groupMode:'member'}};
}
test('member sees roster but owner actions must be denied',async()=>{
 const {input,calls}=memberFixture();
 assert.ok((await checkProject(input)).memberVerified);
 assert.deepEqual(calls,['change_member_role','create_group']);
});
test('delegated privileges, swapped identity and stale-version responses cannot pass',async()=>{
 await assert.rejects(checkProject(memberFixture({invite:true}).input),/regular membership/);
 await assert.rejects(checkProject({...memberFixture().input,ownedId:id}),/different project/);
 await assert.rejects(checkProject(memberFixture({status:409}).input),/permission denial/);
});

test('manager must have invitation permission only and cannot manage roles or groups',async()=>{
 const config={role:'manager',invite:true};
 const {input,calls}=memberFixture(config);
 assert.ok((await checkProject({...input,groupMode:'manager'})).managerVerified);
 assert.deepEqual(calls,['change_member_role','create_group']);
 for(const extra of [{assign:true},{invite:false},{role:'member'}]){
  await assert.rejects(checkProject({...memberFixture({...config,...extra}).input,groupMode:'manager'}),/invitation-only/);
 }
});
test('owner promotion uses current versions, verifies persisted flags and avoids repeat writes',async()=>{
 const {args}=fixture(true),target=crypto.randomUUID();
 let writes=0;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner',version:3}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner'},{membership_id:target,version:1,
    role:writes?'manager':'member',can_invite:!!writes,can_assign:false}]);
  assert.ok(path.endsWith('change_member_role'));
  const body=JSON.parse(opts.body);
  assert.deepEqual([body.p_project_id,body.p_membership_id,body.p_member_version,body.p_project_version,
    body.p_role,body.p_can_invite,body.p_can_assign],[id,target,1,3,'manager',true,false]);
  writes++;return new Response(null,{status:204});
 };
 for(let i=0;i<2;i++)assert.ok((await checkProject({...args,fetcher,projectId:id,groupMode:'promote'})).promotionVerified);
 assert.equal(writes,1);
 await assert.rejects(checkProject({...memberFixture().input,groupMode:'promote'}),/two-person/);
});

test('assignment-only check rejects lingering invitation rights',async()=>{
 const config={role:'manager',assign:true};
 const {input}=memberFixture(config);
 assert.ok((await checkProject({...input,groupMode:'assignment'})).assignmentVerified);
 await assert.rejects(checkProject({...memberFixture({...config,invite:true}).input,groupMode:'assignment'}),/assignment-only/);
});
test('permission switch requires an invitation-only manager and saves once',async()=>{
 const {args}=fixture(true),target=crypto.randomUUID();
 let writes=0;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner',version:4}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner'},{membership_id:target,version:2,
    role:'manager',can_invite:!writes,can_assign:!!writes}]);
  assert.ok(path.endsWith('change_member_role'));
  const body=JSON.parse(opts.body);
  assert.deepEqual([body.p_project_id,body.p_membership_id,body.p_member_version,body.p_project_version,
    body.p_role,body.p_can_invite,body.p_can_assign],[id,target,2,4,'manager',false,true]);
  writes++;return new Response(null,{status:204});
 };
 for(let i=0;i<2;i++)assert.ok((await checkProject({...args,fetcher,projectId:id,groupMode:'switchAssignment'})).switchVerified);
 assert.equal(writes,1);
});

test('manager without grants remains distinct from a regular member and either grant',async()=>{
 const verify=config=>checkProject({...memberFixture(config).input,groupMode:'noGrants'});
 assert.ok((await verify({role:'manager'})).noGrantsVerified);
 for(const config of [{role:'member'},{role:'manager',invite:true},{role:'manager',assign:true}])
   await assert.rejects(verify(config),/without delegated/);
});
test('clearing assignment keeps the manager role and is retry-safe',async()=>{
 const {args}=fixture(true),target=crypto.randomUUID();
 let writes=0;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner',version:5}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner'},{membership_id:target,version:3,
    role:'manager',can_invite:false,can_assign:!writes}]);
  assert.ok(path.endsWith('change_member_role'));
  const body=JSON.parse(opts.body);
  assert.deepEqual([body.p_membership_id,body.p_role,body.p_can_invite,body.p_can_assign],[target,'manager',false,false]);
  writes++;return new Response(null,{status:204});
 };
 for(let i=0;i<2;i++)assert.ok((await checkProject({...args,fetcher,projectId:id,groupMode:'clearGrants'})).cleared);
 assert.equal(writes,1);
});

test('both grants still exclude owner actions and require both flags',async()=>{
 const verify=config=>checkProject({...memberFixture({role:'manager',...config}).input,groupMode:'bothGrants'});
 assert.ok((await verify({invite:true,assign:true})).bothVerified);
 for(const config of [{invite:true},{assign:true},{}])await assert.rejects(verify(config),/both permissions/);
});
test('grant both requires an existing manager and reuses the saved result',async()=>{
 const {args}=fixture(true),target=crypto.randomUUID();
 let writes=0, role='member';
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner',version:6}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner'},{membership_id:target,version:4,
    role,can_invite:!!writes,can_assign:!!writes}]);
  assert.ok(path.endsWith('change_member_role'));
  const body=JSON.parse(opts.body);
  assert.deepEqual([body.p_membership_id,body.p_role,body.p_can_invite,body.p_can_assign],[target,'manager',true,true]);
  writes++;return new Response(null,{status:204});
 };
 const grant=()=>checkProject({...args,fetcher,projectId:id,groupMode:'grantBoth'});
 await assert.rejects(grant,/starting permissions/);
 role='manager';
 for(let i=0;i<2;i++)assert.ok((await grant()).bothSaved);
 assert.equal(writes,1);
});

test('demotion clears both grants on the same member and retries without a second write',async()=>{
 const {args}=fixture(true),target=crypto.randomUUID();
 let writes=0, full=false;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner',version:7}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner'},{membership_id:target,version:5,
    role:writes?'member':'manager',can_invite:!writes,can_assign:full&&!writes}]);
  assert.ok(path.endsWith('change_member_role'));
  const b=JSON.parse(opts.body);
  assert.deepEqual([b.p_project_id,b.p_membership_id,b.p_role,b.p_can_invite,b.p_can_assign],[id,target,'member',false,false]);
  writes++;return new Response(null,{status:204});
 };
 const demote=()=>checkProject({...args,fetcher,projectId:id,groupMode:'demote'});
 await assert.rejects(demote,/starting permissions/);
 full=true;
 for(let i=0;i<2;i++)assert.ok((await demote()).demoted);
 assert.equal(writes,1);
});

test('removal checks target, confirmation and remaining owner',async()=>{
 const {args}=fixture(true), target=crypto.randomUUID(),owner=crypto.randomUUID();
 let writes=0;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?')) return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner',version:7}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner',membership_id:owner},...writes?[]:[
   {role:'member',membership_id:target,display_name:'Tester',version:4,can_invite:false,can_assign:false}]]);
  assert.ok(path.endsWith('remove_member'));
  const b=JSON.parse(opts.body);
  assert.deepEqual([b.p_project_id,b.p_membership_id,b.p_project_version,b.p_member_version],[id,target,7,4]);
  writes++;return new Response(null,{status:204});
 };
 const remove=confirmRemoval=>checkProject({...args,fetcher,projectId:id,groupMode:'remove',confirmRemoval});
 await assert.rejects(remove(()=>false),/canceled/);assert.equal(writes,0);
 assert.ok((await remove((name,pid)=>name==='Tester' && pid===id)).removed);
 await assert.rejects(remove(()=>true),/two-person/);assert.equal(writes,1);
});
test('removed account must retain B and lose A including groups',async()=>{
 const {args}=fixture(false),ownedId=crypto.randomUUID();
 const run=leak=>checkProject({...args,projectId:id,ownedId,groupMode:'removedAccess',fetcher:(path,opts)=>{
  if(path.endsWith('list_projects'))return Response.json([{id:ownedId,role:'owner'}]);
  if(path.endsWith('list_groups') && leak)return Response.json([{id}]);
  return args.fetcher(path,opts);
 }});
 assert.ok((await run(false)).removedAccess);await assert.rejects(run(true),/still visible/);
});

test('transfer requires confirmation and current versions, verifies the original identities and cannot repeat',async()=>{
 const {args}=fixture(true), a=crypto.randomUUID(), b=crypto.randomUUID(), ownedId=crypto.randomUUID();
 let writes=0, browserB=false;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?')) return args.fetcher(path,opts);
  const former={role:'manager',can_invite:true,can_assign:true};
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',version:10,
    ...(writes&&!browserB?former:{role:'owner'})},...(browserB?[{id:ownedId,role:'owner'}]:[])]);
  if(path.endsWith('list_members'))return Response.json([
    {membership_id:a,...(writes?former:{role:'owner'})},
    {membership_id:b,display_name:'Tester',version:2,role:writes?'owner':'manager',can_invite:true,can_assign:false}]);
  if(path.endsWith('list_groups'))return Response.json([{name:'Group privacy test',membership_ids:[a]}]);
  assert.ok(path.endsWith('transfer_ownership'));
  const body=JSON.parse(opts.body);
  assert.deepEqual([body.p_project_id,body.p_membership_id,body.p_project_version,body.p_member_version],[id,b,10,2]);
  writes++;return new Response(null,{status:204});
 };
 const transfer=confirmTransfer=>checkProject({...args,fetcher,projectId:id,groupMode:'transfer',confirmTransfer});
 await assert.rejects(transfer(()=>false),/canceled/);assert.equal(writes,0);
 assert.ok((await transfer((name,pid)=>name==='Tester' && pid===id)).transferred);
 await assert.rejects(transfer(()=>true),/two-person/);
 browserB=true;
 await assert.rejects(transfer(()=>true),/invitation-only/);
 const verify=ownedId=>checkProject({...args,fetcher,groupMode:'verifyTransfer',projectId:id,ownedId});
 await assert.rejects(verify(id),/both projects/);
 assert.ok((await verify(ownedId)).transferVerified);
 assert.equal(writes,1);
});

test('former owner retains both grants and all five checks require explicit permission denial',async()=>{
 const {args}=fixture(true), mid=crypto.randomUUID(), calls=[];
 const manager={role:'manager',can_invite:true,can_assign:true};
 let status=403;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  const op=path.split('/').pop();
  if(op==='list_projects')return Response.json([{id,name:'Private isolation test',...manager}]);
  if(op==='list_members')return Response.json([{role:'owner'},{membership_id:mid,...manager}]);
  const body=JSON.parse(opts.body);
  assert.equal(body.p_project_id,id);assert.equal(body.p_project_version,-1);
  if(op==='delete_project')assert.equal(body.p_confirmation,'');
  calls.push(op);
  return Response.json({code:status===403?'42501':'PT409'},{status});
 };
 const run=()=>checkProject({...args,fetcher,projectId:id,groupMode:'formerOwner'});
 assert.ok((await run()).formerOwnerVerified);
 assert.deepEqual(calls,['change_member_role','remove_member','transfer_ownership','create_group','delete_project']);
 status=409;await assert.rejects(run,/permission denial/);
 manager.role='owner';await assert.rejects(run,/former owner/);
});

test('owner leave requires a permission denial and unchanged ownership',async()=>{
 const {args}=fixture(true),mid=crypto.randomUUID();
 let status=403, changed=false, attempted=false;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:changed&&attempted?'manager':'owner',version:9}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner',membership_id:mid},{role:'manager',can_invite:true,can_assign:true}]);
  assert.ok(path.endsWith('leave_project'));
  const body=JSON.parse(opts.body);
  assert.equal(body.p_project_id,id);assert.equal(body.p_project_version,-1);
  attempted=true;
  return Response.json({code:status===403?'42501':'PT409'},{status});
 };
 const run=()=>checkProject({...args,fetcher,projectId:id,groupMode:'ownerLeaveCheck'});
 assert.ok((await run()).ownerLeaveBlocked);
 status=409;await assert.rejects(run,/permission denial/);
 status=403;changed=true;attempted=false;await assert.rejects(run,/after the check/);
});

test('voluntary leave needs consent, hides all A data and preserves both projects for B',async()=>{
 const {args}=fixture(true),mid=crypto.randomUUID(),ownedId=crypto.randomUUID();
 let asOwner=false,left=false,leak=false;
 const manager={role:'manager',can_invite:true,can_assign:true,membership_id:mid};
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  const visible=asOwner||!left;
  if(path.endsWith('list_projects'))return Response.json(visible?[{id,name:'Private isolation test',version:12,role:asOwner?'owner':'manager',can_invite:true,can_assign:true},{id:ownedId,role:'owner'}]:[]);
  if(path.endsWith('list_members'))return Response.json(visible?[{role:'owner'},...(left?[]:[manager])]:[]);
  if(path.endsWith('list_groups'))return Response.json(visible||leak?[{name:'Group privacy test',membership_ids:left&&!leak?[]:[mid]}]:[]);
  assert.ok(path.endsWith('leave_project'));assert.equal(JSON.parse(opts.body).p_project_version,12);
  left=true;return new Response(null,{status:204});
 };
 const run=(mode,yes=true)=>checkProject({...args,fetcher,groupMode:mode,projectId:id,ownedId,confirmLeave:()=>yes});
 await assert.rejects(run('leaveTest',false),/canceled/);assert.equal(left,false);
 asOwner=true;await assert.rejects(run('leaveTest'),/former owner/);assert.equal(left,false);
 asOwner=false;assert.ok((await run('leaveTest')).leftTest);
 asOwner=true;assert.ok((await run('verifyLeave')).leaveVerified);
 leak=true;await assert.rejects(run('verifyLeave'),/group cleanup/);
 asOwner=false;left=false;await assert.rejects(run('leaveTest'),/loss of access/);
});

test('edit only the empty test group, verify ownership and retry without another write',async()=>{
 const {args}=fixture(true),mid=crypto.randomUUID(),gid=crypto.randomUUID();
 let writes=0,extra=true,changed=false;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner',version:12}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner',membership_id:mid},...(extra?[{role:'member'}]:[])]);
  if(path.endsWith('list_groups'))return Response.json([{id:gid,name:writes?'Group privacy test updated':'Group privacy test',
    membership_ids:writes&&!changed?[mid]:[],version:2}]);
  assert.ok(path.endsWith('update_group'));
  const {p_request_id,...body}=JSON.parse(opts.body);
  assert.ok(p_request_id);
  assert.deepEqual(body,{p_project_id:id,p_group_id:gid,p_name:'Group privacy test updated',p_membership_ids:[mid],p_project_version:12,p_group_version:2});
  writes++;return Response.json(gid);
 };
 const run=()=>checkProject({...args,fetcher,projectId:id,groupMode:'editGroup'});
 await assert.rejects(run(),/sole owner/);assert.equal(writes,0);
 extra=false;assert.ok((await run()).groupEdited);assert.ok((await run()).groupEdited);
 changed=true;await assert.rejects(run(),/empty test group/);assert.equal(writes,1);
});

test('delete only the confirmed updated group and verify the owner remains',async()=>{
 const {args}=fixture(true),mid=crypto.randomUUID(),gid=crypto.randomUUID();
 let deleted=false,wrong=true,loseOwner=false;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner',version:13}]);
  if(path.endsWith('list_members'))return Response.json(deleted&&loseOwner?[]:[{role:'owner',membership_id:mid}]);
  if(path.endsWith('list_groups'))return Response.json(deleted?[]:[{id:gid,name:wrong?'Other':'Group privacy test updated',membership_ids:[mid],version:3}]);
  assert.ok(path.endsWith('delete_group'));
  const {p_request_id,...body}=JSON.parse(opts.body);
  assert.ok(p_request_id);
  assert.deepEqual(body,{p_project_id:id,p_group_id:gid,p_project_version:13,p_group_version:3});
  deleted=true;return Response.json(gid);
 };
 const run=yes=>checkProject({...args,fetcher,projectId:id,groupMode:'deleteTestGroup',confirmGroupDeletion:(pid,name)=>yes&&pid===id&&name==='Group privacy test updated'});
 await assert.rejects(run(true),/test group/);wrong=false;
 await assert.rejects(run(false),/canceled/);assert.equal(deleted,false);
 loseOwner=true;await assert.rejects(run(true),/unchanged ownership/);
 deleted=false;loseOwner=false;assert.ok((await run(true)).groupDeleted);
 await assert.rejects(run(true),/test group/);
});

test('direct writes use only impossible keys and require explicit privilege errors',async()=>{
 const {args}=fixture(true),seen=new Set();
 let status=403,code='42501';
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner'}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner'}]);
  const [table,filter]=path.split('/').pop().split('?');
  const key=table==='group_memberships'?'group_id':'id';
  assert.equal(filter,opts.method==='POST'?undefined:key+'=is.null');
  if(opts.method!=='DELETE')assert.deepEqual(JSON.parse(opts.body),{[key]:null});
  seen.add(table+opts.method);
  return Response.json({code},{status});
 };
 const run=()=>checkProject({...args,fetcher,projectId:id,groupMode:'directWrites'});
 assert.ok((await run()).writesDenied);assert.equal(seen.size,15);
 code='other';await assert.rejects(run(),/permission denial/);
 status=200;await assert.rejects(run(),/permission denial/);
 status=401;await assert.rejects(run(),/permission denial/);
});

test('group guards isolate the wrong membership from the stale version and verify no group appeared',async()=>{
 const {args}=fixture(true),ownedId=crypto.randomUUID(),a=crypto.randomUUID(),b=crypto.randomUUID();
 let calls=0,bad=false,changed=false;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  const body=JSON.parse(opts.body);
  if(path.endsWith('list_projects'))return Response.json([id,ownedId].map(pid=>({id:pid,name:'Private isolation test',role:'owner',version:12})));
  if(path.endsWith('list_members'))return Response.json([{role:'owner',membership_id:body.p_project_id===id?a:b}]);
  if(path.endsWith('list_groups'))return Response.json(changed&&calls===2?[{}]:[]);
  assert.ok(path.endsWith('create_group'));assert.equal(body.p_project_id,id);
  const first=++calls===1;
  assert.deepEqual(body.p_membership_ids,[first?b:a]);assert.equal(body.p_project_version,first?12:11);
  return Response.json({code:bad?'other':first?'22023':'PT409'},{status:first?400:409});
 };
 const run=(other=ownedId)=>checkProject({...args,fetcher,projectId:id,ownedId:other,groupMode:'groupGuards'});
 await assert.rejects(run(id),/different project/);assert.equal(calls,0);
 assert.ok((await run()).guardsVerified);assert.equal(calls,2);
 calls=0;bad=true;await assert.rejects(run(),/expected 22023/);
 calls=0;bad=false;changed=true;await assert.rejects(run(),/group appeared/);
});

test('owner session baseline is read only and requires both project and roster',async()=>{
 const {args}=fixture(true);
 let role='owner',visible=true;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role}]);
  assert.ok(path.endsWith('list_members'));assert.equal(JSON.parse(opts.body).p_project_id,id);
  return Response.json(visible?[{role:'owner'}]:[]);
 };
 const run=()=>checkProject({...args,fetcher,projectId:id,groupMode:'ownerAccess'});
 assert.ok((await run()).ownerAccess);
 role='member';await assert.rejects(run(),/Expected access/);
 role='owner';visible=false;await assert.rejects(run(),/Expected access/);
});

test('deletion guards never send a valid name and require both errors and surviving projects',async()=>{
 const {args}=fixture(true),ownedId=crypto.randomUUID(),mid=crypto.randomUUID();
 let calls=0,missing=false,wrong=false;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json((missing&&calls===2?[id]:[id,ownedId]).map(pid=>({id:pid,name:'Private isolation test',role:'owner',version:10})));
  if(path.endsWith('list_members'))return Response.json([{role:'owner',membership_id:mid}]);
  assert.ok(path.endsWith('delete_project'));
  const body=JSON.parse(opts.body);
  assert.equal(body.p_confirmation,'');assert.equal(body.p_project_id,id);
  const first=++calls===1;
  assert.equal(body.p_project_version,first?10:9);
  return Response.json({code:wrong?'42501':first?'22023':'PT409'},{status:first?400:409});
 };
 const run=(other=ownedId)=>checkProject({...args,fetcher,projectId:id,ownedId:other,groupMode:'deletionGuards'});
 await assert.rejects(run(id),/distinct/);assert.equal(calls,0);
 assert.ok((await run()).deletionGuardsVerified);assert.equal(calls,2);
 calls=0;wrong=true;await assert.rejects(run(),/expected 22023/);assert.equal(calls,1);
 calls=0;wrong=false;missing=true;await assert.rejects(run(),/both projects/);
});

test('outsider deletion checks require hidden projects, invalid inputs and two explicit denials',async()=>{
 const {args}=fixture(false),ownedId=crypto.randomUUID(),seen=[];
 let visible=true,conflict=false;
 const fetcher=async(path,opts)=>{
  if(path.endsWith('list_projects')&&visible)return Response.json([{id:ownedId}]);
  if(!path.endsWith('delete_project'))return args.fetcher(path,opts);
  const body=JSON.parse(opts.body);
  assert.equal(body.p_confirmation,'');assert.equal(body.p_project_version,-1);
  seen.push(body.p_project_id);
  if(conflict&&body.p_project_id===ownedId)return Response.json({code:'PT409'},{status:409});
  return Response.json({code:'42501'},{status:403});
 };
 const run=(other=ownedId)=>checkProject({...args,fetcher,projectId:id,ownedId:other,groupMode:'outsiderDeletion'});
 await assert.rejects(run(id),/distinct/);await assert.rejects(run(),/visible/);assert.equal(seen.length,0);
 visible=false;assert.ok((await run()).outsiderDeletionDenied);assert.deepEqual(seen,[id,ownedId]);
 conflict=true;await assert.rejects(run(),/permission denial/);
});

test('owner direct reads request zero rows and require five explicit denials',async()=>{
 const {args}=fixture(true),seen=new Set();
 let status=403,code='42501';
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  if(path.endsWith('list_projects'))return Response.json([{id,name:'Private isolation test',role:'owner'}]);
  if(path.endsWith('list_members'))return Response.json([{role:'owner'}]);
  assert.equal(opts.method,'GET');assert.equal(opts.body,undefined);
  const endpoint=new URL(path);
  assert.equal(endpoint.searchParams.get('limit'),'0');
  seen.add(endpoint.pathname.split('/').pop());
  return Response.json(status===200?[]:{code},{status});
 };
 const run=()=>checkProject({...args,fetcher,projectId:id,groupMode:'directReads'});
 assert.ok((await run()).readsDenied);
 assert.deepEqual(seen,new Set(['projects','memberships','groups','group_memberships','tasks']));
 code='other';await assert.rejects(run(),/permission denial/);
 status=200;await assert.rejects(run(),/permission denial/);
 status=401;await assert.rejects(run(),/permission denial/);
});

test('delete only the older modified A with typed name and identical retry, then verify B',async()=>{
 const {args}=fixture(true),keep=crypto.randomUUID(),mid=crypto.randomUUID(),name='Private isolation test';
 const calls=[];
 let loseB=false,group=false;
 const fetcher=async(path,opts)=>{
  if(path.includes('profiles?'))return args.fetcher(path,opts);
  const body=JSON.parse(opts.body);
  if(path.endsWith('list_projects'))return Response.json([
   {id,role:'owner',name,version:12,created_at:'2026-01-01'},
   {id:keep,role:'owner',name,version:1,created_at:'2026-01-02'}
  ].filter(p=>!calls.length||(!loseB&&p.id===keep)));
  if(path.endsWith('list_members'))return Response.json(calls.length&&body.p_project_id===id?[]:[{role:'owner',membership_id:mid}]);
  if(path.endsWith('list_groups'))return Response.json(group?[{}]:[]);
  assert.ok(path.endsWith('delete_project'));calls.push(body);return new Response(null,{status:204});
 };
 const run=(typed,projectId=id,ownedId=keep)=>checkProject({...args,fetcher,projectId,ownedId,groupMode:'deleteProjectA',confirmProjectDeletion:()=>typed});
 await assert.rejects(run(name,keep,id),/older/);
 await assert.rejects(run(name,id,id),/different/);
 await assert.rejects(run(null),/Canceled/);
 await assert.rejects(run(name+' '),/incorrect/);
 group=true;await assert.rejects(run(name),/groups/);group=false;
 assert.equal(calls.length,0);
 assert.ok((await run(name)).projectADeleted);
 assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
 assert.equal(calls[0].p_project_id,id);assert.equal(calls[0].p_project_version,12);assert.ok(calls[0].p_request_id);
 await assert.rejects(run(name),/older/);assert.equal(calls.length,2);
 calls.length=0;loseB=true;await assert.rejects(run(name),/verification incomplete/);
});

test('old project ID rejects five changes and no changes target the retained project',async()=>{
 const {args}=fixture(false),keep=crypto.randomUUID(),seen=new Set();
 let conflict=false;
 const fetcher=async(path,opts)=>{
  if(path.endsWith('list_projects'))return Response.json([{id:keep,role:'owner',name:'Private isolation test'}]);
  if(path.includes('profiles?')||path.includes('/list_'))return args.fetcher(path,opts);
  const body=JSON.parse(opts.body);
  assert.equal(body.p_project_id,id);assert.equal(body.p_project_version,-1);
  seen.add(path.split('/').pop());
  return Response.json({code:conflict?'PT409':'42501'},{status:conflict?409:403});
 };
 const run=(projectId,ownedId)=>checkProject({...args,fetcher,projectId,ownedId,groupMode:'deletedAccess'});
 await assert.rejects(run(keep,id),/original IDs/);assert.equal(seen.size,0);
 assert.ok((await run(id,keep)).deletedAccessDenied);
 assert.deepEqual(seen,new Set(['create_group','change_member_role','transfer_ownership','remove_member','leave_project']));
 conflict=true;await assert.rejects(run(id,keep),/permission denial/);
});

test('draft rehearsal checks owner scope, fixed retries, token stability, expiry and membership',async()=>{
 const {args}=fixture(true);
 const member=crypto.randomUUID();
 const draft={project_name:'Task Test',recipient_email:'draft-check@example.test',invitation_id:crypto.randomUUID(),
   token:'a'.repeat(64),created_at:'2026-12-24T10:00:00Z',expires_at:'2026-12-31T10:00:00Z'};
 const keys=[];
 async function run(mode){
   let reads=0;
   const fetcher=async(path,opts)=>{
     if(path.includes('profiles?'))return args.fetcher(path,opts);
     const rpc=path.split('/').pop();
     const data=JSON.parse(opts.body);
     let result;
     if(rpc==='list_projects')result=[{id,name:mode==='wrong'?'Project B':'Task Test',role:mode==='member'?'member':'owner'}];
     else if(rpc==='list_members')result=mode==='changed'&&reads++ ? [] : [{role:'owner',membership_id:member}];
     else if(rpc==='create_invitation'){
       assert.equal(data.p_project_id,id);assert.equal(data.p_recipient_email,draft.recipient_email);
       keys.push(data.p_request_id);
       result=mode==='expiry'?{...draft,expires_at:draft.created_at}:draft;
     }else{
       assert.equal(rpc,'get_invitation_draft');assert.equal(data.p_invitation_id,draft.invitation_id);
       result=mode==='token'?{...draft,token:'b'.repeat(64)}:draft;
     }
     return Response.json(result);
   };
   return checkProject({...args,projectId:id,groupMode:'draft',fetcher});
 }
 for(const mode of ['wrong','member'])await assert.rejects(run(mode),/Expected one/);
 assert.equal(keys.length,0);
 assert.deepEqual(await run('ok'),{draftVerified:true});
 assert.equal(keys.length,2);assert.equal(keys[0],keys[1]);
 await assert.rejects(run('expiry'),/lifetime/);
 await assert.rejects(run('token'),/Draft changed/);
 await assert.rejects(run('changed'),/Membership changed/);
});

test('nonmember draft check requires two permission denials and cannot submit a valid write',async()=>{
 const {args}=fixture(false);
 const invitationId=crypto.randomUUID();
 async function run(status){
  const calls=[];
  const fetcher=async(path,opts)=>{
   if(!path.includes('invitation'))return args.fetcher(path,opts);
   const body=JSON.parse(opts.body);
   calls.push(path.split('/').pop());
   assert.equal(body.p_project_id,id);
   if(path.endsWith('get_invitation_draft'))assert.equal(body.p_invitation_id,invitationId);
   else assert.equal(body.p_request_id,null);
   return Response.json({code:status===403?'42501':'22023'},{status});
  };
  const result=await checkProject({...args,projectId:id,invitationId,groupMode:'draftOutsider',fetcher});
  assert.deepEqual(calls,['get_invitation_draft','create_invitation']);
  return result;
 }
 assert.deepEqual(await run(403),{draftDenied:true});
 for(const status of [200,400,401]) await assert.rejects(run(status),/permission denial/);
 await assert.rejects(checkProject({...fixture(true).args,projectId:id,invitationId,groupMode:'draftOutsider'}),/nonmember/);
});

test('synthetic wrong recipient requires narrow preview, denial and intact draft and roster',async()=>{
  const {args}=fixture(true);
  const member=crypto.randomUUID();
  const draft={project_name:'Task Test',inviter_name:'Fixture',recipient_email:'draft-check@example.test',
    invitation_id:crypto.randomUUID(),token:'b'.repeat(64),
    created_at:'2026-12-24T10:00:00Z',expires_at:'2026-12-31T10:00:00Z'};
  async function run(mode){
    let reads=0;
    const fetcher=async(path,opts)=>{
      if(path.includes('profiles?'))return args.fetcher(path,opts);
      const rpc=path.split('/').pop();
      const data=JSON.parse(opts.body);
      switch(rpc){
        case 'list_projects':return Response.json([{id,name:'Task Test',role:'owner'}]);
        case 'list_members':return Response.json(reads++ && mode==='changed'?[]:[{role:'owner',membership_id:member}]);
        case 'create_invitation':
          assert.equal(data.p_request_id,'7b563f34-f425-4c42-a2dc-15e97e7d0477');
          assert.equal(data.p_recipient_email,draft.recipient_email);
          return Response.json(mode==='real'?{...draft,recipient_email:'other@example.test'}:draft);
        case 'preview_invitation':
          return Response.json({project_name:'Task Test',inviter_name:'Fixture',...(mode==='wide'?{extra:true}:{})});
        case 'accept_invitation':
          assert.ok(data.p_token===draft.token);
          return Response.json({code:'42501'},{status:mode==='allowed'?200:mode==='session'?401:403});
        case 'get_invitation_draft':
          assert.equal(data.p_invitation_id,draft.invitation_id);
          return Response.json(mode==='gone'?null:draft);
        default:throw new Error('Unexpected RPC');
      }
    };
    return checkProject({...args,projectId:id,groupMode:'wrongRecipient',fetcher});
  }
  assert.deepEqual(await run('ok'),{wrongRecipientDenied:true});
  await assert.rejects(run('wide'),/Unexpected preview/);
  await assert.rejects(run('real'),/Unexpected draft/);
  for(const mode of ['allowed','session'])await assert.rejects(run(mode),/permission denial/);
  await assert.rejects(run('gone'),/Draft changed/);
  await assert.rejects(run('changed'),/Membership changed/);
});

test('outsider cancellation requires hidden project, valid IDs and explicit permission denial',async()=>{
  const invitationId=crypto.randomUUID();
  const args={projectId:id,invitationId,groupMode:'cancelOutsider'};
  async function run(status,code){
    const base=fixture(false).args;
    let attempts=0;
    const fetcher=async(path,opts)=>{
      if(!path.includes('invitation'))return base.fetcher(path,opts);
      assert.ok(path.endsWith('/cancel_invitation'));
      assert.deepEqual(JSON.parse(opts.body),{p_project_id:id,p_invitation_id:invitationId});
      attempts++;
      return Response.json({code},{status});
    };
    const result=await checkProject({...base,...args,fetcher});
    assert.equal(attempts,1);
    return result;
  }
  assert.deepEqual(await run(403,'42501'),{cancelDenied:true});
  for(const status of [200,400,401])await assert.rejects(run(status,'42501'),/permission denial/);
  await assert.rejects(run(403,'other'),/permission denial/);
  await assert.rejects(checkProject({...fixture(true).args,...args}),/nonmember/);
  await assert.rejects(checkProject({...fixture(false).args,...args,invitationId:'invalid'}),/nonmember/);
});

test('only confirmed owner cancels synthetic draft and verifies both denials',async()=>{
  const {args}=fixture(true);
  const invitationId=crypto.randomUUID(), membership_id=crypto.randomUUID();
  for(const mode of ['manager','real','stop','preview','draft','ok']){
    let cancelled=false;
    const fetcher=async(path,opts)=>{
      if(path.includes('profiles?'))return args.fetcher(path,opts);
      const rpc=path.split('/').pop();
      const denied=()=>Response.json({code:'42501'},{status:403});
      const preview={project_name:'Task Test',inviter_name:'Fixture'};
      if(rpc==='list_projects')return Response.json([{id,name:'Task Test',role:mode==='manager'?'manager':'owner'}]);
      if(rpc==='list_members')return Response.json([{membership_id,role:'owner'}]);
      if(rpc==='preview_invitation')return cancelled && mode!=='preview'?denied():Response.json(preview);
      assert.deepEqual(JSON.parse(opts.body),{p_project_id:id,p_invitation_id:invitationId});
      if(rpc==='get_invitation_draft')return cancelled && mode!=='draft'?denied():Response.json({
        ...preview,invitation_id:invitationId,token:'b'.repeat(64),recipient_email:mode==='real'?'other@example.test':'draft-check@example.test',
        created_at:'2026-12-24T10:00:00Z',expires_at:'2026-12-31T10:00:00Z'});
      assert.equal(rpc,'cancel_invitation');
      assert.equal(cancelled,false);
      cancelled=true;
      return new Response(null,{status:204});
    };
    const result=checkProject({...args,projectId:id,invitationId,groupMode:'cancelOwner',fetcher,confirmCancellation:()=>mode!=='stop'});
    if(mode==='ok')assert.deepEqual(await result,{ownerCancelled:true});
    else await assert.rejects(result,/Expected one|Unexpected draft|Cancellation stopped|permission denial/);
    assert.equal(cancelled,['preview','draft','ok'].includes(mode));
  }
});
