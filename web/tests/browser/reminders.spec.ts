import {test,expect} from '@playwright/test';
import {fixture,id,owner} from './projectFixture';

const endpoint='**/rpc/get_due_reminders';
const item=(n:number)=>({id:id(n),project_id:owner,title:'Due '+n,occurrence_key:id(n)+':1:1',
  created_at:'2026-01-02T03:30:00Z',creator_name:'Casey Reed',assigned_at:null,version:1,link:'#/projects/'+owner+'/tasks/'+id(n),reminder_at:'2026-12-25T10:00:00.123456Z'});
const batch=<T>(items:T[],next_cursor:unknown=null)=>({
  items,next_cursor,server_time:'2026-12-27T00:00:00Z'
});

test('polls loaded pages, deduplicates and keeps keyboard focus',async({page})=>{
  await fixture(page);
  let calls=0;
  const cursor={id:id(1),reminder_at:item(1).reminder_at};
  await page.route(endpoint,route=>{
    calls++;
    const args=route.request().postDataJSON();
    if(args.p_after_id){
      expect(args).toEqual({p_after_id:cursor.id,p_after_at:cursor.reminder_at});
      return route.fulfill({json:batch([item(1),item(2)])});
    }
    return route.fulfill({json:batch([item(1)],cursor)});
  });
  await page.goto('/#/reminders');
  await page.getByRole('button',{name:'Show more'}).click();
  const link=page.getByRole('link',{name:'Due 2'});
  await link.focus();
  const before=calls;
  await expect.poll(()=>calls,{timeout:5000}).toBeGreaterThanOrEqual(before+2);
  await expect(page.locator('.workspace li')).toHaveCount(2);
  await expect(link).toBeFocused();
});

test('inactive tabs pause, resume immediately and discard obsolete results',async({page})=>{
  await fixture(page);
  let calls=0;
  let block=false;
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  await page.route(endpoint,async route=>{
    const n=++calls;
    if(block)await held;
    await route.fulfill({json:batch([item(n)])});
  });
  await page.goto('/#/reminders');
  await expect(page.locator('.workspace li')).toHaveCount(1);
  block=true;
  const initial=calls;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect.poll(()=>calls).toBe(initial+1);
  await page.waitForTimeout(2150);
  expect(calls).toBe(initial+1);
  await page.evaluate(()=>{
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  release();
  await page.waitForTimeout(2150);
  expect(calls).toBe(initial+1);
  await expect(page.getByText('Due '+(initial+1),{exact:true})).toHaveCount(0);
  await page.evaluate(()=>{
    Reflect.deleteProperty(document,'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByText('Due '+(initial+2),{exact:true})).toBeVisible({timeout:1800});
  await page.context().setOffline(true);
  await expect(page.getByText(/out of date/)).toBeVisible();
  const paused=calls;
  await page.waitForTimeout(2150);
  expect(calls).toBe(paused);
  await page.context().setOffline(false);
  await expect.poll(()=>calls,{timeout:1800}).toBeGreaterThan(paused);
});

test('focus reconciles failures, access denial and empty results',async({page})=>{
  await fixture(page);
  let status=200;
  await page.route(endpoint,route=>route.fulfill({status,json:status===200?batch([item(1)]):
    status===204?undefined:{code:status===403?'42501':'PGRST202'}}));
  await page.goto('/#/reminders');
  const link=page.getByText('Due 1');
  await expect(link).toBeVisible();
  const focus=()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  status=404;
  await focus();
  await expect(page.getByText(/out of date/)).toBeVisible({timeout:1800});
  await expect(link).toBeVisible();
  status=403;
  await focus();
  await expect(link).toHaveCount(0,{timeout:1800});
  await page.route(endpoint,route=>route.fulfill({json:batch([])}));
  await focus();
  await expect(page.getByText('No reminders due.')).toBeVisible({timeout:1800});
});

test('a saved mutation reconciles immediately and sign-out stops polling',async({page})=>{
  const state=await fixture(page);
  let refreshed=false;
  let calls=0;
  await page.route(endpoint,route=>{
    calls++;
    if(state.writes.some(w=>w.name==='create_project'))refreshed=true;
    return route.fulfill({json:batch([])});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'New project'}).click();
  await page.getByLabel('Project name').fill('Release');
  await page.getByRole('dialog').getByRole('button',{name:'Create project'}).click();
  await expect.poll(()=>refreshed,{timeout:1800}).toBe(true);
  await page.getByRole('button',{name:'Sign out'}).click();
  await expect(page.getByRole('button',{name:'Continue with Google'})).toBeVisible();
  const stopped=calls;
  await page.waitForTimeout(2150);
  expect(calls).toBe(stopped);
});

test('uses the profile zone across DST and preserves original attribution after reassignment',async({page})=>{
  await fixture(page);
  await page.route('**/rpc/bootstrap_profile',route=>route.fulfill({json:{
    id:'fixture-id',display_name:'Morgan Lee',timezone:'America/New_York'
  }}));
  const first={...item(1),reminder_at:'2026-07-12T18:45:00Z'};
  let changed=false;
  await page.route(endpoint,route=>route.fulfill({json:batch([changed?
    {...first,assigned_at:'2026-06-03T13:15:00Z',occurrence_key:first.id+':1:2',version:2}:first])}));
  await page.setViewportSize({width:360,height:740});
  await page.goto('/#/reminders');
  const card=page.locator('.reminders li');
  const assigned=card.getByText('Assigned',{exact:true});
  const original=async()=>{
    await expect(card.locator('dt')).toContainText(['Due','Created','Assigned by']);
    await expect(card.locator('dd').nth(0)).toHaveText(/Jul 12, 2026.*2:45 PM EDT/);
    await expect(card.locator('dd').nth(1)).toHaveText(/Jan 1, 2026.*10:30 PM EST/);
    await expect(card.locator('dd').nth(2)).toHaveText('Casey Reed');
    await expect(card.locator('time').first()).toHaveAttribute('datetime',first.reminder_at);
    await expect(card).not.toContainText('America/New_York');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  };
  await expect(card).toBeVisible();
  await expect(assigned).toHaveCount(0);
  await original();
  changed=true;
  await expect(assigned).toBeVisible({timeout:5000});
  await expect(card.locator('dd').last()).toHaveText(/Jun 3, 2026.*9:15 AM EDT/);
  await original();
});

test('historical reminders omit unknown metadata and pick up creator data on refresh',async({page})=>{
  await fixture(page);
  let creator:string|null=null;
  await page.route(endpoint,route=>route.fulfill({json:batch([{...item(1),creator_name:creator}])}));
  await page.goto('/#/reminders');
  const card=page.locator('.reminders li');
  await expect(card.locator('dt')).toHaveText(['Due','Created']);
  await expect(card.locator('time').first()).toContainText('UTC');
  creator='Casey Reed';
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(card.locator('dt')).toHaveText(['Due','Created','Assigned by']);
  await expect(card.locator('dd').last()).toHaveText(creator);
});

test('opening a task keeps its reminder, returning rechecks access before showing old data',async({page})=>{
  const state=await fixture(page);
  const due=item(1);
  let lost=false;
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  await page.route(endpoint,async route=>{
    if(lost)await hold;
    await route.fulfill({json:batch(lost?[]:[due])});
  });
  await page.route('**/rpc/list_tasks',route=>route.fulfill({json:[{
    ...due,status:'open',description:'Check the brief',assignee_id:id(4),can_edit:true
  }]}));
  await page.goto('/#/reminders');
  const reminder=page.getByRole('link',{name:due.title});
  const visit=async()=>{
    await reminder.click();
    await expect(page.getByRole('heading',{name:due.title})).toBeVisible();
  };
  await visit();
  await page.getByRole('link',{name:'My reminders'}).click();
  await expect(reminder).toBeVisible();
  expect(state.writes).toEqual([]);
  await visit();
  state.projects.splice(0,1);
  lost=true;
  await page.getByRole('link',{name:'My reminders'}).click();
  await expect(page.getByRole('heading',{name:'My reminders'})).toBeVisible();
  try{
    await expect(reminder).toHaveCount(0,{timeout:1000});
    await expect(page.getByText('Loading reminders…')).toBeVisible();
  }finally{release();}
  await expect(page.getByText('No reminders due.')).toBeVisible();
  await page.goto('/'+due.link);
  await expect(page.getByRole('heading',{name:'Page unavailable'})).toBeVisible();
  await expect(page.getByText(due.title)).toHaveCount(0);
});

test('two open tabs reconcile schedule changes, completion and reconnect without duplicates',async({page,context})=>{
  const peer=await context.newPage();
  const tabs=[page,peer];
  let items=[item(1)];
  for(const tab of tabs){
    await fixture(tab);
    await tab.route(endpoint,route=>route.fulfill({json:batch(items)}));
    await tab.goto('/#/reminders');
    await expect(tab.getByText('Due 1')).toBeVisible();
  }
  items=[];
  for(const tab of tabs)await expect(tab.getByText('No reminders due.')).toBeVisible();
  items=[{...item(1),occurrence_key:id(1)+':2:1',title:'New schedule',version:2}];
  for(const tab of tabs)await expect(tab.getByText('New schedule')).toBeVisible();
  await context.setOffline(true);
  for(const tab of tabs)await expect(tab.getByText(/out of date/)).toBeVisible();
  items=[item(2)];
  await context.setOffline(false);
  for(const tab of tabs){
    await expect(tab.locator('.reminders li')).toHaveText([/Due 2/]);
    await tab.reload();
    await expect(tab.locator('.reminders li')).toHaveText([/Due 2/]);
  }
  items=[];
  for(const tab of tabs)await expect(tab.getByText('No reminders due.')).toBeVisible();
});

test('a revoked session clears all pages even when denial arrives on a later page',async({page})=>{
  await fixture(page);
  let revoked=false;
  const cursor={id:id(1),reminder_at:item(1).reminder_at};
  await page.route(endpoint,route=>{
    if(!route.request().postDataJSON().p_after_id)return route.fulfill({json:batch([item(1)],cursor)});
    return revoked?route.fulfill({status:401,json:{code:'PGRST301'}}):route.fulfill({json:batch([item(2)])});
  });
  await page.goto('/#/reminders');
  await page.getByRole('button',{name:'Show more'}).click();
  await expect(page.locator('.reminders li')).toHaveCount(2);
  revoked=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.reminders li')).toHaveCount(0);
  await expect(page.getByText(/out of date/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Show more'})).toHaveCount(0);
});

test('server eligibility wins over fast and slow device clocks on visit and resume',async({page})=>{
  await fixture(page);
  const due=item(1);
  let eligible=false;
  await page.route(endpoint,route=>route.fulfill({json:{
    ...batch(eligible?[due]:[]),server_time:eligible?due.reminder_at:'2026-12-25T10:00:00.123455Z'
  }}));
  await page.clock.setFixedTime(new Date('2026-12-26T10:00:00Z'));
  await page.goto('/#/reminders');
  await expect(page.getByText('No reminders due.')).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-12-24T10:00:00Z'));
  eligible=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('link',{name:due.title})).toBeVisible();
  await page.reload();
  await expect(page.locator('.reminders li')).toHaveCount(1);
});
