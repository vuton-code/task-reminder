import {test,expect} from '@playwright/test';
import {fixture,owner,manager,regular} from './projectFixture';

test('keyboard copy, exact text and denied or missing clipboard',async({page})=>{
  const state=await fixture(page);
  await page.setViewportSize({width:360,height:740});
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:(text:string)=>new Promise<void>(resolve=>{
        Object.assign(window,{resolveCopy:()=>{Reflect.set(window,'copiedText',text);resolve();}});
      })
    }});
  });
  const recipient='guest@example.test';
  const requests:string[]=[];
  await page.route('**/rpc/create_invitation',route=>{
    requests.push(route.request().postDataJSON().p_request_id);
    if(requests.length===1)return route.fulfill({status:403,json:{code:'42501'}});
    return route.fulfill({json:{recipient_email:recipient,project_name:'Studio launch',inviter_name:'Morgan',
      token:'a'.repeat(64),expires_at:'2031-01-01T12:00:00Z'}});
  });
  await page.goto('/#/projects/'+owner);
  await page.getByLabel('Recipient’s Google email').fill(recipient);
  const create=page.getByText('Create invitation draft');
  await create.click();
  await expect(page.getByRole('alert')).toContainText('Couldn’t load');
  const previewHeading=page.locator('div.invitation h3');
  await expect(previewHeading).toHaveCount(0);
  await create.click();
  await expect(previewHeading).toHaveText('Invitation draft');
  await expect(page.getByText('Invitation draft',{exact:true})).toBeFocused();
  expect(requests).toEqual([expect.any(String),requests[0]]);
  const link=new URL('/',page.url()).href+'#/invite/'+'a'.repeat(64);
  const body=await page.getByRole('textbox',{name:'Message',exact:true}).inputValue();
  for(const value of [link,recipient,'Wed, 01 Jan 2031 12:00:00 GMT'])expect(body).toContain(value);
  const email='Invitation to join Studio launch\n\n'+body;
  for(const [name,text] of [['email',email],['link',link]]){
    await page.getByText('Copy '+name,{exact:true}).press('Enter');
    await expect(page.locator('.invitation [role=status]')).toBeEmpty();
    await page.evaluate(()=>Reflect.get(window,'resolveCopy')());
    expect(await page.evaluate(()=>Reflect.get(window,'copiedText'))).toBe(text);
    await expect(page.locator('.invitation [role=status]')).toContainText('copied.');
  }
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:()=>Promise.reject()}}));
  await page.getByText('Copy email').click();
  await expect(page.getByRole('textbox',{name:'Copy manually'})).toHaveValue(email);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:undefined}));
  await page.getByText('Copy link').click();
  await expect(page.getByRole('textbox',{name:'Copy manually'})).toHaveValue(link);
  await expect(page.getByRole('textbox',{name:'Copy manually'})).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(state.writes).toEqual([]);
  expect(requests).toHaveLength(2);
});

test('only authorized roles can create drafts',async({page})=>{
  const state=await fixture(page);
  await page.goto('/#/projects/'+manager);
  await expect(page.getByText('Create invitation draft')).toBeVisible();
  state.projects[1].can_invite=false;
  for(const id of [regular,manager]){
    await page.goto('/#/projects/'+id);
    await expect(page.getByRole('heading',{name:state.projects.find(p=>p.id===id)!.name})).toBeVisible();
    await expect(page.getByText('Create invitation draft')).toHaveCount(0);
  }
});
