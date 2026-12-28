import test from 'node:test';
import assert from 'node:assert/strict';
import {taskTestCounts,pendingDraft,inspectPendingReference} from '../scripts/manager-join-core.mjs';
test('preview only allows the two expected fields and returns no private draft',async()=>{
  const invitation=crypto.randomUUID(),email='fixture@example.test',calls=[];
  const preview={project_name:'Task Test',inviter_name:'fixture'};
  const draft={...preview,invitation_id:invitation,recipient_email:email,token:'a'.repeat(64),created_at:'2026-12-01',expires_at:'2026-12-08'};
  const rpc=async op=>{calls.push(op);return op==='get_invitation_draft'?draft:preview};
  assert.equal(await inspectPendingReference(rpc,id,invitation,email),true);
  assert.deepEqual(calls,['get_invitation_draft','preview_invitation']);
  await assert.rejects(inspectPendingReference(rpc,id,invitation,'other@example.test'));
  preview.extra=true;
  await assert.rejects(inspectPendingReference(rpc,id,invitation,email));
});
test('recipient check requires private draft denial and never accepts',async()=>{
  const invitation=crypto.randomUUID();
  assert.equal(await inspectPendingReference(async(op,args,deny)=>{
    assert.equal(op,'get_invitation_draft');
    assert.equal(args.p_invitation_id,invitation);
    assert.equal(deny,true);
  },id,invitation),true);
  await assert.rejects(inspectPendingReference(async()=>{throw Error()},id,invitation));
});
test('one confirmed draft, no send or accept, no private data returned',async()=>{
  const calls=[],email='fixture@example.test';
  const rpc=async(op,args)=>{
    calls.push(op);
    if(op==='list_projects')return [{id,name:'Task Test',role:'owner'}];
    if(op==='create_invitation'){
      assert.equal(args.p_recipient_email,email);
      assert.equal(args.p_project_id,id);
      return {project_name:'Task Test',recipient_email:email,created_at:'2026-12-01',expires_at:'2026-12-08'};
    }
    return op==='list_tasks'?[{},{}]:[{}];
  };
  await assert.rejects(pendingDraft(rpc,id,email,()=>false));
  assert.equal(calls.includes('create_invitation'),false);
  calls.length=0;
  assert.equal(await pendingDraft(rpc,id,email,()=>true),undefined);
  assert.deepEqual(calls,['list_projects','list_members','list_groups','list_tasks','create_invitation']);
});
const id=crypto.randomUUID();
for(const owner of [true,false]){
  test('Task Test returns counts only, owner='+owner,async()=>{
    const counts=await taskTestCounts(async(op,args)=>{
      if(op==='list_projects')return owner?[{id,name:'Task Test',role:'owner'}]:[];
      assert.deepEqual(args,{p_project_id:id});
      assert.ok(['list_members','list_tasks','list_groups'].includes(op));
      return owner?[{private:'fixture'}]:[];
    },id);
    assert.deepEqual(counts,{visible:owner,members:+owner,groups:+owner,tasks:+owner});
  });
}
test('reject mismatched project and malformed list',async()=>{
  await assert.rejects(taskTestCounts(async()=>[{id,name:'Other'}],id));
  await assert.rejects(taskTestCounts(async op=>op==='list_projects'?[]:null,id));
});
