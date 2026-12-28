import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeReplayCheck } from '../scripts/session-replay-core.mjs';
const url='https://bsadzpxnfognmzrmpuga.supabase.co';
function fixture({broken=false,exp=Math.floor(Date.now()/1000)+3600,badBaseline=false}={}) {
 let ended=false;const calls=[];
 const token='fixture.'+Buffer.from(JSON.stringify({iss:url+'/auth/v1',sub:'fixture-id',exp})).toString('base64url')+'.fixture';
 const fetcher=async(path,options)=>{
  calls.push({path,options});
  if(!path.startsWith(url+'/rest/v1/')) throw new Error('Unexpected destination');
  const active=!ended||broken;
  const isRead=path.includes('/profiles?');
  const isPreferences=path.endsWith('/update_preferences');
  const data=isRead?(active?[{id:badBaseline?'other-id':'fixture-id'}]:[]):
    active?(isPreferences?{code:'22023'}:{id:'fixture-id'}):{code:'42501'};
  return new Response(JSON.stringify(data),{status:isRead||active&&!isPreferences?200:active?400:403,headers:{date:new Date().toUTCString()}});
 };
 return {args:{url,key:'sb_publishable_fixture',token,fetcher,signOut:async()=>{ended=true;}},calls};
}
test('replays the same token after sign-out and changes no preferences',async()=>{
 const {args,calls}=fixture();const results=await executeReplayCheck(args);
 assert.equal(results.length,3);assert.ok(results.every(r=>r.passed));assert.equal(calls.length,6);
 assert.ok(calls.every(c=>c.options.headers.Authorization==='Bearer '+args.token));
 assert.ok(calls.filter(c=>c.path.endsWith('update_preferences')).every(c=>c.options.body==='{"display_name":null,"timezone":null}'));
 assert.ok(!JSON.stringify(results).includes(args.token));
});
test('does not report a pass when sign-out leaves app access active',async()=>{
 const {args}=fixture({broken:true});assert.ok((await executeReplayCheck(args)).every(r=>!r.passed));
});
test('refuses expired tokens rather than crediting natural expiry',async()=>{
 const {args}=fixture({exp:Math.floor(Date.now()/1000)-1});await assert.rejects(()=>executeReplayCheck(args),/expiry/);
});
test('requires a working same-user baseline before signing out',async()=>{
 const {args}=fixture({badBaseline:true});let called=false;args.signOut=async()=>{called=true;};
 await assert.rejects(()=>executeReplayCheck(args),/starting session/);assert.equal(called,false);
});
test('never sends captured credentials to another backend',async()=>{
 const {args,calls}=fixture();args.url='https://elsewhere.invalid';await assert.rejects(()=>executeReplayCheck(args),/destination/);assert.equal(calls.length,0);
});
test('network failures cannot count as successful denial',async()=>{
 const {args}=fixture();args.fetcher=async()=>{throw new Error('offline');};await assert.rejects(()=>executeReplayCheck(args),/offline/);
});

test('project check requires live owner access and rejects leaked reads or validation after logout',async()=>{
 const projectId=crypto.randomUUID();
 const run=async(mode)=>{
  const {args}=fixture();let ended=false;
  const fetcher=async(path,opts)=>{
   if(path.includes('profiles?'))return args.fetcher(path,opts);
   assert.equal(opts.headers.Authorization,'Bearer '+args.token);
   const body=JSON.parse(opts.body);
   const reply=(data,status=200)=>Response.json(data,{status,headers:{date:new Date().toUTCString()}});
   if(path.endsWith('list_projects'))return reply(ended&&mode!=='leak'?[]:[{id:projectId,name:'Private isolation test',role:'owner',version:3}]);
   assert.equal(body.p_project_id,projectId);
   if(path.endsWith('list_members'))return reply(ended&&mode!=='leak'?[]:[{role:'owner'}]);
   assert.ok(path.endsWith('create_group'));assert.equal(body.p_request_id,null);assert.equal(body.p_name,null);
   return (ended&&mode!=='leak')||mode==='blocked'?reply({code:'42501'},403):reply({code:'22023'},400);
  };
  return executeReplayCheck({...args,fetcher,projectId,signOut:async()=>{assert.notEqual(mode,'blocked');ended=true;}});
 };
 assert.deepEqual((await run()).map(r=>r.passed),[true,true,true]);
 assert.deepEqual((await run('leak')).map(r=>r.passed),[false,false,false]);
 await assert.rejects(run('blocked'),/baseline/);
});
