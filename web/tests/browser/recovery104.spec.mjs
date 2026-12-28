import {test,expect} from '@playwright/test';
import {valid} from '../../../.browser-automation/validate-104.mjs';

test.use({serviceWorkers:'block',trace:'off',video:'off',screenshot:'off'});
const recipient='guest@example.test';
const reference='10000000-0000-4000-8000-000000000104';
const now=Date.UTC(2026,11,27);
const draft={
  invitation_id:reference,recipient_email:recipient,token:'c'.repeat(64),
  inviter_name:'Fixture Owner',project_name:'Invitation Journey 104',
  created_at:new Date(now-86400000).toISOString(),
  expires_at:new Date(now+6*86400000).toISOString()
};

function recover(record,time){
  if(!valid(record,reference,recipient) || Date.parse(record.created_at)>time ||
     Date.parse(record.expires_at)<=time) throw Error('Hold recovery');
  return '/#/invite/'+record.token;
}

test('104F rejects stale or mismatched synthetic drafts',()=>{
  for(const change of [{recipient_email:'other@example.test'},{invitation_id:'other'},
    {project_name:'Other'},{token:'invalid'},{expires_at:'invalid'}]){
    expect(()=>recover({...draft,...change},now)).toThrow('Hold recovery');
  }
  expect(()=>recover(draft,Date.parse(draft.expires_at))).toThrow('Hold recovery');
  expect(()=>recover(draft,now-2*86400000)).toThrow('Hold recovery');
});

test('104F signed-out recovery stops at simulated return',async({page,baseURL})=>{
  expect(baseURL).toBe('http://127.0.0.1:5183');
  const invite=recover(draft,now);
  const user={id:'guest',email:recipient,app_metadata:{provider:'google'},user_metadata:{}};
  const previews=[];
  let blocked=false,exchanged=false;
  await page.context().route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    const block=()=>{blocked=true;return route.abort()};
    if(url.href.includes(draft.token)) return block();
    if(url.origin===baseURL && req.method()==='GET') return route.continue();
    if(url.origin!=='https://fixture.supabase.co') return block();
    const ok=json=>route.fulfill({json});
    switch(url.pathname){
      case '/auth/v1/authorize':
        if(url.searchParams.get('provider')!=='google' ||
           url.searchParams.get('redirect_to')!==baseURL+'/') return block();
        return route.fulfill({contentType:'text/html',body:'<meta http-equiv="refresh" content="0;url='+baseURL+'/?code=fixture">'});
      case '/auth/v1/token':
        exchanged=true;
        return ok({access_token:'fixture',refresh_token:'fixture',token_type:'bearer',expires_in:3600,user});
      case '/auth/v1/user':return ok(user);
      case '/rest/v1/rpc/bootstrap_profile':return ok({id:user.id,display_name:'Guest',timezone:'UTC'});
      case '/rest/v1/rpc/preview_invitation':
        if(req.method()!=='POST'||req.postDataJSON().p_token!==draft.token) return block();
        previews.push(exchanged);
        return ok({project_name:draft.project_name,inviter_name:draft.inviter_name});
      default:return block();
    }
  });
  await page.goto(invite);
  const preview=async()=>{
    await expect(page.locator('.join-project strong')).toHaveText([draft.inviter_name,draft.project_name]);
    await expect(page.locator('.person,.project-card,.task-card')).toHaveCount(0);
    expect(blocked).toBe(false);
  };
  await preview();
  await expect(page.getByText('Accept invitation')).toHaveCount(0);
  await expect(page.getByText(recipient)).toHaveCount(0);
  await page.getByRole('button',{name:'Continue with Google'}).click();
  await expect(page.getByRole('button',{name:'Accept invitation'})).toBeVisible({timeout:5000});
  await preview();
  await expect(page.locator('.account-email')).toHaveText(recipient);
  expect(page.url()===baseURL+invite).toBe(true);
  expect(previews).toEqual([false,true]);
  expect(blocked).toBe(false);
});
