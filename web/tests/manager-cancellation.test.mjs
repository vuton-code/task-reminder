import test from 'node:test';
import assert from 'node:assert/strict';
import {runCancellation} from '../scripts/manager-cancellation-core.mjs';
import {pilotSession} from '../scripts/project-isolation-core.mjs';

const url='https://bsadzpxnfognmzrmpuga.supabase.co';
function fixture(){
  const id=crypto.randomUUID(),name='Manager Cancellation Test';
  const owner={role:'owner',membership_id:crypto.randomUUID(),can_invite:true,can_assign:true};
  const manager={role:'manager',membership_id:crypto.randomUUID(),can_invite:true,can_assign:false};
  const state={manager,id,name,rows:[],reports:[],requests:[],saved:new Map(),cancelCalls:0};
  const ui={confirm:()=>true,sharePair:p=>state.pair=p,readPair:()=>state.pair,report:m=>state.reports.push(m)};
  const storage={getItem:k=>state.saved.get(k),setItem:(k,v)=>state.saved.set(k,v)};
  async function run(action,who=manager){
    const sub=who.membership_id;
    const token='x.'+Buffer.from(JSON.stringify({sub,iss:url+'/auth/v1',exp:Date.now()/1000+600})).toString('base64url')+'.x';
    const fetcher=async(path,opts)=>{
      const op=path.split('/').pop(),args=JSON.parse(opts.body||'{}');
      const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{date:new Date().toUTCString()}});
      const denied=()=>response({code:state.code||'42501'},403);
      if(op.startsWith('profiles?'))return response([{id:sub}]);
      if(op==='list_projects')return response([{...who,id,name:state.name}]);
      if(op==='preview_invitation'){
        const row=state.rows.find(r=>r.token===args.p_token);
        return row?.live || state.leak ? response({project_name:name,inviter_name:row.inviter_name}):denied();
      }
      assert.equal(args.p_project_id,id);
      if(op==='list_members')return response([owner,manager]);
      if(op==='create_invitation'){
        state.requests.push(args.p_request_id);
        let row=state.rows.find(r=>r.request===args.p_request_id);
        if(!row){
          row={invitation_id:crypto.randomUUID(),project_name:name,recipient_email:args.p_recipient_email,
            inviter_name:who.role,token:crypto.randomUUID().replaceAll('-','').repeat(2),
            created_at:'2026-12-01',expires_at:'2026-12-08',live:true,request:args.p_request_id};
          state.rows.push(row);
        }
        if(state.timeout)throw new Error('timeout');
        return response(row);
      }
      const row=state.rows.find(r=>r.invitation_id===args.p_invitation_id);
      const allowed=row?.live && (who===owner || (who.can_invite && row.inviter_name===who.role));
      if(op==='get_invitation_draft')return allowed?response(row):denied();
      assert.equal(op,'cancel_invitation');
      state.cancelCalls++;
      if(!allowed && !state.allowBug)return denied();
      row.live=false;
      return new Response(null,{status:204});
    };
    const session=await pilotSession({url,key:'fixture',token,fetcher});
    await runCancellation(session,id,action,storage,ui);
  }
  return Object.assign(state,{ui,run,owner});
}

test('all three scenarios, separate request IDs and owner cleanup',async()=>{
  const f=fixture();
  await f.run('createOwn');
  await f.run('cancelOwn');
  assert.equal(f.rows[0].live,false);
  await f.run('createOwner',f.owner);
  const before=structuredClone(f.rows);
  await f.run('denyOwner');
  assert.deepEqual(f.rows,before);
  await f.run('verifyOwner',f.owner);
  await f.run('cleanupOwner',f.owner);
  await f.run('createRevoked');
  const pending=structuredClone(f.rows);
  f.manager.can_invite=false;
  await f.run('denyRevoked');
  assert.deepEqual(f.rows,pending);
  assert.equal(f.cancelCalls,4);
  await f.run('cleanupRevoked',f.owner);
  assert.ok(f.rows.every(r=>!r.live));
  assert.equal(new Set(f.requests).size,3);
  assert.equal(new Set(f.rows.map(r=>r.recipient_email)).size,3);
  for(const row of f.rows)assert.ok(!JSON.stringify([[...f.saved],f.reports,f.pair]).includes(row.token));
});
test('ambiguous creation retry reuses request, subsequent run only reopens',async()=>{
  const f=fixture();
  f.timeout=true;
  await assert.rejects(f.run('createOwn'));
  f.timeout=false;
  await f.run('createOwn');
  await f.run('createOwn');
  assert.equal(f.requests.length,2);
  assert.equal(f.requests[0],f.requests[1]);
  assert.equal(f.rows.length,1);
});
test('wrong role, grant, project, or missing explicit confirmation stops changes',async()=>{
  const f=fixture();
  await assert.rejects(f.run('createOwn',f.owner));
  f.manager.can_assign=true;
  await assert.rejects(f.run('createOwn'));
  f.manager.can_assign=false;
  f.name='Task Test';
  await assert.rejects(f.run('createOwn'));
  f.name='Manager Cancellation Test';
  f.ui.confirm=()=>false;
  await f.run('createOwn');
  assert.equal(f.requests.length,0);
});
test('revocation must actually occur and use the original manager tab',async()=>{
  const f=fixture();
  await f.run('createRevoked');
  await assert.rejects(f.run('denyRevoked'));
  f.manager.can_invite=false;
  f.saved.clear();
  await assert.rejects(f.run('denyRevoked'));
  assert.equal(f.cancelCalls,0);
});
test('reject foreign IDs, unexpected denial codes and an accidental success',async()=>{
  const f=fixture();
  await f.run('createOwner',f.owner);
  const pair=f.pair;
  for(const bad of [undefined,'invalid',crypto.randomUUID()+':'+f.rows[0].invitation_id]){
    f.pair=bad;
    await assert.rejects(f.run('denyOwner'));
  }
  f.pair=pair;
  f.code='99999';
  await assert.rejects(f.run('denyOwner'));
  assert.equal(f.cancelCalls,0);
  f.code=null;
  f.allowBug=true;
  await assert.rejects(f.run('denyOwner'));
  assert.equal(f.reports.length,1);
});
test('cancel requires confirmation, matching synthetic recipient and failed preview',async()=>{
  const f=fixture();
  await f.run('createOwn');
  f.ui.confirm=()=>false;
  await f.run('cancelOwn');
  f.ui.confirm=()=>true;
  const email=f.rows[0].recipient_email;
  f.rows[0].recipient_email='different@example.test';
  await assert.rejects(f.run('cancelOwn'));
  assert.equal(f.cancelCalls,0);
  f.rows[0].recipient_email=email;
  f.leak=true;
  await assert.rejects(f.run('cancelOwn'));
  assert.equal(f.reports.length,1);
});
