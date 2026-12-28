import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareDraft,previewJoin} from '../scripts/manager-join-core.mjs';
const name='Manager Cancellation Test',id=crypto.randomUUID(),email='recipient@example.test';
const owner={name,id,role:'owner'},member={name,id,role:'member',can_assign:false,can_invite:false,membership_id:crypto.randomUUID()};
const token='a'.repeat(64),transfer=id+':'+token;
test('owner retries reuse a fresh ID without storing recipient or token',async()=>{
  const saved=new Map(),requests=[];
  const storage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)};
  const rpc=async(op,args)=>{
    if(op.startsWith('list_'))return [owner];
    assert.equal(op,'create_invitation');
    requests.push(args.p_request_id);
    return {project_name:name,recipient_email:email,token,created_at:'2026-12-01',expires_at:'2026-12-08'};
  };
  for(let i=0;i<2;i++)assert.ok(await prepareDraft({rpc,profileId:id},id,email,storage)===transfer);
  assert.equal(requests.length,2);
  assert.equal(requests[0],requests[1]);
  assert.match(requests[0],/^[a-f0-9-]{36}$/);
  assert.equal(saved.size,1);
  await assert.rejects(prepareDraft({rpc,profileId:id},crypto.randomUUID(),email,storage));
  assert.equal(requests.length,2);
});
function fixture(overrides={}){
  const prior={id:crypto.randomUUID(),role:'member'};
  let joined=false;
  const rpc=async(op,args)=>{
    if(op in overrides)return overrides[op];
    if(op==='list_projects')return joined?[prior,member]:[prior];
    if(op==='list_members')return joined?[owner,member]:[];
    if(op==='list_groups'||op==='list_tasks')return [];
    assert.ok(args.p_token===token);
    if(op==='preview_invitation')return {project_name:name,inviter_name:'Owner'};
    assert.equal(op,'accept_invitation');
    joined=true;
    return {project_id:id,membership_id:member.membership_id};
  };
  return {rpc,joined:()=>joined};
}
test('Task Test preview requires the correct project and preserves the existing manager',async()=>{
  const prior={id:crypto.randomUUID(),role:'manager',membership_id:crypto.randomUUID(),can_assign:false,can_invite:false};
  let calls=0;
  const rpc=async op=>{
    if(op==='list_projects')return calls?[prior,{...member,name:'Task Test'}]:[prior];
    if(op==='list_members')return calls?[owner,member]:[];
    if(op==='list_groups'||op==='list_tasks')return [];
    if(op==='preview_invitation')return {project_name:'Task Test',inviter_name:'Owner'};
    assert.equal(op,'accept_invitation');calls++;
    return {project_id:id,membership_id:member.membership_id};
  };
  await assert.rejects(previewJoin(rpc,transfer));
  const preview=await previewJoin(rpc,transfer,'Task Test');
  assert.equal(calls,0);
  await preview.accept();
  assert.equal(calls,1);
});
test('preview is read-only until explicit acceptance, preserving other membership',async()=>{
  const f=fixture();
  const pending=await previewJoin(f.rpc,transfer);
  assert.equal(f.joined(),false);
  await pending.accept();
  assert.equal(f.joined(),true);
});
for(const list of ['list_projects','list_members','list_groups','list_tasks']){
  test('stop on pending access through '+list,async()=>{
    const f=fixture({[list]:[owner]});
    await assert.rejects(previewJoin(f.rpc,transfer));
    assert.equal(f.joined(),false);
  });
}
test('invalid transfer and unexpected preview stop before acceptance',async()=>{
  const f=fixture({preview_invitation:{project_name:name,inviter_name:'Owner',extra:true}});
  await assert.rejects(previewJoin(f.rpc,'invalid'));
  await assert.rejects(previewJoin(f.rpc,transfer));
  assert.equal(f.joined(),false);
});
test('denied acceptance never reports success',async()=>{
  const f=fixture({accept_invitation:null});
  const pending=await previewJoin(f.rpc,transfer);
  await assert.rejects(pending.accept());
});
