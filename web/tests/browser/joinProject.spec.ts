import {test,expect} from '@playwright/test';
import {fixture,regular} from './projectFixture';

const token='b'.repeat(64);
const invite='/#/invite/'+token;
const preview={project_name:'Product design',inviter_name:'Morgan Lee'};
const unavailable={status:403,json:{code:'42501',message:'INTERNAL DETAIL'}};

test('synthetic Google callback resumes preview and requires explicit acceptance',async({page,baseURL})=>{
  const calls:string[]=[];
  const user={id:'fixture-id',email:'guest@example.test',app_metadata:{provider:'google'},user_metadata:{}};
  const project={id:regular,name:preview.project_name,role:'member',can_invite:false,can_assign:false,version:1,created_at:'2026-01-01'};
  const old={...project,id:'10000000-0000-4000-8000-000000000001',role:'manager',name:'Existing project'};
  let joined=false;
  await page.route('https://fixture.supabase.co/**',async route=>{
    const request=route.request(),url=new URL(request.url());
    expect(url.href.includes(token)).toBe(false);
    const name=url.pathname.split('/').pop()!;
    calls.push(name);
    const ok=(json:unknown)=>route.fulfill({json});
    switch(name){
      case 'authorize':{
        expect(url.searchParams.get('provider')).toBe('google');
        const callback=new URL(url.searchParams.get('redirect_to')!);
        expect(callback.origin).toBe(baseURL);
        // WebKit cannot fulfill intercepted requests with a 302.
        return route.fulfill({contentType:'text/html',body:'<meta http-equiv="refresh" content="0;url='+baseURL+'/?code=fixture">'});
      }
      case 'token':return ok({access_token:'fixture',refresh_token:'fixture',token_type:'bearer',expires_in:3600,user});
      case 'user':return ok(user);
      case 'bootstrap_profile':return ok({id:user.id,display_name:'Guest',timezone:'UTC'});
      case 'preview_invitation':
        expect(request.postDataJSON().p_token===token).toBe(true);
        return ok({...preview,private_field:'INTERNAL DETAIL'});
      case 'accept_invitation':
        expect(request.postDataJSON().p_token===token).toBe(true);
        joined=true;
        return ok({project_id:regular,membership_id:'new'});
      case 'list_projects':return ok(joined?[old,project]:[old]);
      case 'list_groups':return ok([]);
      case 'list_members':return ok([{...project,membership_id:'owner',role:'owner',display_name:'Morgan Lee'},
        {...project,membership_id:'new',display_name:'Guest'}]);
      default:return route.abort();
    }
  });
  await page.goto(invite);
  await expect(page.getByText(preview.project_name)).toBeVisible();
  await expect(page.getByText('INTERNAL DETAIL')).toHaveCount(0);
  await expect(page.getByText('Accept invitation')).toHaveCount(0);
  await page.getByText('Continue with Google').click();
  const accept=page.getByRole('button',{name:'Accept invitation'});
  await expect(accept).toBeVisible();
  expect(calls).toContain('token');
  expect(calls.filter(n=>n==='preview_invitation')).toHaveLength(2);
  expect(calls.some(n=>n.startsWith('list_')||n==='accept_invitation')).toBe(false);
  await accept.press('Enter');
  const dialog=page.getByRole('dialog',{name:'Join Product design?'});
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleDescription('You’ll join this project as a regular member.');
  const cancel=dialog.getByRole('button',{name:'Cancel'});
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(accept).toBeFocused();
  await accept.press('Enter');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(accept).toBeFocused();
  await accept.press('Enter');
  await expect(cancel).toBeFocused();
  expect(calls).not.toContain('accept_invitation');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button',{name:'Confirm and join'})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading',{name:'Project members'})).toBeVisible();
  expect(page.url().includes(token)).toBe(false);
  await expect(page.locator('.person').filter({hasText:'Guest'})).toContainText('Member access');
  await page.getByText('My projects',{exact:true}).click();
  await expect(page.locator('.project-card').filter({hasText:old.name})).toContainText('Manager');
  await expect(page.locator('.project-card').filter({hasText:project.name})).toContainText('Member');
  expect(calls.filter(n=>n==='accept_invitation')).toHaveLength(1);
});

test('narrow invitation dialog wraps long names and never retries an uncertain join',async({page})=>{
  await page.setViewportSize({width:320,height:568});
  await fixture(page);
  const name='A'.repeat(100);
  let requests=0;
  await page.route('**/rpc/preview_invitation',route=>route.fulfill({json:{...preview,project_name:name}}));
  await page.route('**/rpc/accept_invitation',route=>{
    requests++;
    return route.abort();
  });
  await page.goto(invite);
  const accept=page.getByRole('button',{name:'Accept invitation'});
  await accept.click();
  const dialog=page.getByRole('dialog',{name:'Join '+name+'?'});
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await expect(dialog).toBeHidden();
  await accept.click();
  expect(requests).toBe(0);
  await dialog.getByRole('button',{name:'Confirm and join'}).click();
  await expect(page.getByRole('alert')).toContainText('couldn’t confirm');
  await expect(accept).toHaveCount(0);
  expect(requests).toBe(1);
});

test('retrying a failed preview restores the invitation without joining',async({page})=>{
  const state=await fixture(page);
  let previews=0;
  await page.route('**/rpc/preview_invitation',route=>{
    previews++;
    return previews===1?route.abort():route.fulfill({json:preview});
  });
  await page.goto(invite);
  await expect(page.getByRole('alert')).toContainText('Check your connection');
  await page.getByRole('button',{name:'Retry preview'}).click();
  await expect(page.getByRole('button',{name:'Accept invitation'})).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(previews).toBe(2);
  expect(state.writes).toEqual([]);
});

test('unavailable preview and wrong account never disclose server details',async({page})=>{
  const state=await fixture(page);
  await page.route('**/rpc/preview_invitation',route=>route.fulfill(unavailable));
  await page.goto(invite);
  await expect(page.getByRole('alert')).toContainText('ask the inviter for a new link');
  await expect(page.getByText('Accept invitation')).toHaveCount(0);
  await page.route('**/rpc/preview_invitation',route=>route.fulfill({json:preview}));
  await page.route('**/rpc/accept_invitation',route=>route.fulfill(unavailable));
  await page.reload();
  await page.getByText('Accept invitation').click();
  await page.getByRole('button',{name:'Confirm and join'}).click();
  await expect(page.getByRole('alert')).toContainText('switch accounts');
  await expect(page.getByText('INTERNAL DETAIL')).toHaveCount(0);
  await expect(page.getByText('Accept invitation')).toHaveCount(0);
  expect(state.writes).toEqual([]);
});
