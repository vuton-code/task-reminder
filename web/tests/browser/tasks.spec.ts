import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {fixture,id,owner,manager,regular} from './projectFixture';
import type {Task} from '../../src/TaskScreen';

const base=(pid=owner)=>'/#/projects/'+pid+'/tasks';
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const field=(page:Page,name:string)=>['Assign to','Time zone','Filter by status'].includes(name)
  ? page.getByRole('combobox',{name,exact:true}) : page.getByLabel(name,{exact:true});
const form=(page:Page)=>page.getByRole('dialog');
const when=(page:Page)=>page.locator('input[type=datetime-local]');
const stamp='2027-03-04T14:00:00Z';
const sample:Task={id:id(7),title:'Review the launch brief',description:'Confirm the timeline with the team.',
  status:'open',assignee_id:id(4),created_at:stamp,assigned_at:stamp,reminder_at:'2027-04-02T19:00:00Z',
  creator_name:'Morgan Lee',version:1,can_edit:true};

async function setup(page:Page,pid=owner){
  const app=await fixture(page);
  const project=app.projects.find(p=>p.id===pid)!;
  const tasks:Task[]=[{...sample},{...sample,id:id(8),title:'Prepare workshop materials',assignee_id:id(5),reminder_at:null},
    {...sample,id:id(9),title:'Share notes with the team',status:'completed',can_edit:false}];
  const state={tasks,project,app,failure:''};
  await page.route('https://fixture.supabase.co/rest/v1/rpc/*_task*',async route=>{
    const req=route.request(),name=new URL(req.url()).pathname.split('/').pop()!;
    const args=req.postDataJSON();
    const error=(code:string,status:number)=>route.fulfill({status,json:{code,message:'PRIVATE SERVER ERROR'}});
    if(args.p_project_id!==pid)return error('42501',403);
    if(name==='list_tasks'){
      if(state.failure==='missing')return error('PGRST202',404);
      return route.fulfill({json:tasks});
    }
    app.writes.push({name,args});
    if(state.failure==='retry')return error('unavailable',500);
    if(state.failure==='conflict'){
      state.failure='';tasks[0].title='New title from another session';tasks[0].version++;project.version++;
      return error('PT409',409);
    }
    let task=tasks.find(t=>t.id===args.p_task_id);
    if(args.p_project_version!==project.version||args.p_task_version!==(task?.version??null))return error('PT409',409);
    if(!task && name==='save_task'){
      task={...sample,id:id(3),version:0,assignee_id:args.p_assignee_id??id(4)};
      tasks.unshift(task);
    }
    if(!task||!task.can_edit)return error('42501',403);
    if(name==='save_task')Object.assign(task,{title:args.p_title,description:args.p_description,reminder_at:args.p_reminder_at});
    else if(name==='assign_task')task.assignee_id=args.p_assignee_id;
    else if(name==='complete_task'){task.status='completed';task.can_edit=false;}
    else return error('unknown',400);
    task.version++;project.version++;
    return route.fulfill({json:task.id});
  });
  return state;
}

test('create for another person, schedule, edit and finish a task',async({page,browserName})=>{
  const {app}=await setup(page);
  await page.goto('/#/projects/'+owner);
  await page.getByRole('link',{name:'Tasks'}).click();
  await expect(page.locator('.task-row')).toHaveCount(3);
  if(browserName==='chromium'){
    await page.screenshot({path:'../artifacts/pilot/tasks.png',fullPage:true});
    expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
  }
  await button(page,'New task').click();
  await field(page,'Task title').fill('Plan the kickoff');
  await field(page,'Assign to').selectOption(id(5));
  await field(page,'Time zone').selectOption('America/Los_Angeles');
  await when(page).fill('2027-04-09T14:30');
  await page.getByLabel(/Description/).fill('Send the agenda');
  await button(page,'Save task').click();
  await page.getByText('Plan the kickoff',{exact:true}).click();
  expect(app.writes[0].args).toMatchObject({p_title:'Plan the kickoff',p_assignee_id:id(5),p_reminder_at:'2027-04-09T21:30:00Z',p_task_id:null});
  await expect(page.getByText('Send the agenda')).toBeVisible();
  await page.reload();await button(page,'Edit task').click();
  await expect(when(page)).toHaveValue('2027-04-09T21:30');
  await field(page,'Task title').fill('Confirm kickoff');
  await when(page).fill('2027-04-10T10:00');
  await button(page,'Save changes').click();
  await expect(page.getByRole('heading',{name:'Confirm kickoff'})).toBeVisible();
  expect(app.writes[1].args).toMatchObject({p_assignee_id:null,p_reminder_at:'2027-04-10T10:00:00Z'});
  await button(page,'Mark complete').click();
  await form(page).getByRole('button',{name:'Mark complete'}).click();
  await expect(page.getByText('Completed',{exact:true})).toBeVisible();
  await expect(button(page,'Edit task')).toHaveCount(0);
  await page.getByText('← All tasks').click();
  await field(page,'Filter by status').selectOption('completed');
  await field(page,'Search tasks').fill('kickoff');
  await expect(page.locator('.task-row')).toHaveCount(1);
  await expect(page.locator('.when')).toHaveCount(0);
});

test('member and invite-only manager have only self assignment and no peer controls',async({page})=>{
  for(const pid of [regular,manager]){
    const state=await setup(page,pid);
    state.tasks[1].can_edit=false;
    await page.goto(base(pid));
    await button(page,'New task').click();
    await expect(field(page,'Assign to')).toBeDisabled();
    await expect(field(page,'Assign to').locator('option')).toHaveCount(1);
    await field(page,'Task title').fill('My own task');
    await button(page,'Save task').click();await expect(page.getByText('My own task')).toBeVisible();
    expect(state.app.writes[0].args.p_assignee_id).toBeNull();
    await page.getByText('Prepare workshop materials').click();
    await expect(page.getByRole('heading',{name:'Prepare workshop materials'})).toBeVisible();
    for(const label of ['Edit task','Reassign task','Mark complete'])await expect(button(page,label)).toHaveCount(0);
    await page.goto('about:blank');await page.unrouteAll({behavior:'wait'});
  }
});

test('assignment manager can reassign, creator stays visible',async({page})=>{
  const state=await setup(page,manager);state.project.can_assign=true;
  await page.goto(base(manager)+'/'+id(7));
  await button(page,'Reassign task').click();
  await field(page,'Assign to').selectOption(id(6));await button(page,'Save assignment').click();
  await expect(page.getByText('Taylor Lin')).toBeVisible();
  await expect(page.locator('dd').filter({hasText:'Morgan Lee'})).toBeVisible();
  expect(state.app.writes[0]).toMatchObject({name:'assign_task',args:{p_task_id:id(7),p_assignee_id:id(6)}});
});

test('clock gaps rejected and repeated minutes require explicit selection on mobile',async({page,browserName})=>{
  const {app}=await setup(page);await page.setViewportSize({width:375,height:812});await page.goto(base());
  await button(page,'New task').click();await field(page,'Task title').fill('Morning review');
  await field(page,'Time zone').selectOption('America/Los_Angeles');
  if(browserName==='chromium'){
    await when(page).fill('2027-04-02T10:30');
    await page.screenshot({path:'../artifacts/pilot/task-create.png'});
  }
  await when(page).fill('2026-03-08T02:30');await button(page,'Save task').click();
  await expect(page.getByRole('alert')).toContainText('skips');
  await when(page).fill('2026-11-01T01:30');await button(page,'Save task').click();
  await expect(page.getByRole('alert')).toContainText('twice');expect(app.writes).toHaveLength(0);
  await page.getByLabel(/Second \(UTC/).check();
  const radio=await page.getByRole('radio').last().boundingBox();
  expect(radio?.width).toBeLessThan(30);
  expect(radio?.height).toBeLessThan(30);
  expect(await form(page).evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  if(browserName==='chromium'){
    await page.screenshot({path:'../artifacts/pilot/task-mobile.png'});
    expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
  }
  await button(page,'Save task').click();
  await expect(page.getByText('Morning review')).toBeVisible();
  expect(app.writes[0].args.p_reminder_at).toBe('2026-11-01T09:30:00Z');
});

test('failed edit keeps draft and request key, conflict requires review before retry',async({page})=>{
  const state=await setup(page);
  await page.goto(base()+'/'+id(7));await button(page,'Edit task').click();
  await button(page,'Clear reminder').click();
  await field(page,'Task title').fill('Preserved draft');
  state.failure='retry';await button(page,'Save changes').click();
  await expect(page.getByRole('alert')).toContainText('Save not confirmed');
  await expect(field(page,'Task title')).toHaveValue('Preserved draft');
  state.failure='conflict';await button(page,'Save changes').click();
  await expect(form(page).getByText('New title from another session')).toBeVisible();
  await expect(button(page,'Save changes')).toBeDisabled();
  await button(page,'Keep my draft').click();await button(page,'Save changes').click();
  await expect(page.getByRole('heading',{name:'Preserved draft'})).toBeVisible();
  const [first,retry,revised]=state.app.writes;
  expect(first.args.p_request_id).toBe(retry.args.p_request_id);
  expect(first.args.p_request_id).not.toBe(revised.args.p_request_id);
  expect(revised.args).toMatchObject({p_project_version:5,p_task_version:2,p_reminder_at:null});
});

test('unavailable database, missing task, and permission loss fail closed',async({page})=>{
  const state=await setup(page);state.failure='missing';await page.goto(base());
  await expect(page.getByText('Task setup pending')).toBeVisible();
  await expect(button(page,'New task')).toHaveCount(0);
  state.failure='';await button(page,'Try again').click();
  await expect(page.locator('.task-row')).toHaveCount(3);
  await page.goto(base()+'/'+id(1));await expect(page.getByText('Task unavailable')).toBeVisible();
  await page.goto(base()+'/'+id(7));await button(page,'Edit task').click();
  state.app.projects.shift();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Page unavailable')).toBeVisible();
  await expect(form(page)).toHaveCount(0);expect(state.app.writes).toHaveLength(0);
});

test('member edits their own work and completes from the list without changing the reminder instant',async({page})=>{
  const {app}=await setup(page,regular);
  await page.goto(base(regular)+'/'+id(7));
  await expect(button(page,'Edit task')).toBeVisible();
  await expect(button(page,'Reassign task')).toHaveCount(0);
  await button(page,'Edit task').click();
  await field(page,'Task title').fill('Follow up');
  await button(page,'Save changes').click();
  await expect(page.getByRole('heading',{name:'Follow up'})).toBeVisible();
  expect(app.writes[0].args.p_reminder_at).toBe(sample.reminder_at);
  await page.getByText('← All tasks').click();
  await button(page,'Complete Follow up').click();await button(page,'Cancel').click();
  expect(app.writes).toHaveLength(1);
  await button(page,'Complete Follow up').click();await button(page,'Mark complete').click();
  await expect(page.locator('.task-row').filter({hasText:'Follow up'})).toContainText('Completed');
  expect(app.writes[1].name).toBe('complete_task');
});

test('website-only delivery schedules, displays and completes through pilot RPCs only',async({page,baseURL,context})=>{
  const {tasks,app}=await setup(page);
  const title='Website delivery fixture';
  const unexpected:string[]=[];
  const allowed=new Set(['bootstrap_profile','list_projects','list_members','list_groups',
    'list_tasks','save_task','get_due_reminders','complete_task']);
  // Install last to inspect the requests before the existing local fixtures answer them.
  await page.route('**/*',async route=>{
    const request=route.request();
    const url=new URL(request.url());
    if(url.origin===baseURL && request.method()==='GET')return route.continue();
    const rpc=url.pathname.split('/').pop()!;
    if(url.origin==='https://fixture.supabase.co' && url.pathname==='/rest/v1/rpc/'+rpc &&
      request.method()==='POST' && allowed.has(rpc))return route.fallback();
    unexpected.push('unexpected request');
    return route.abort();
  });
  await page.routeWebSocket('**/*',socket=>{
    if(new URL(socket.url()).host===new URL(baseURL!).host)socket.connectToServer();
    else {unexpected.push('external socket');void socket.close();}
  });
  context.on('serviceworker',()=>unexpected.push('service worker'));
  page.on('worker',()=>unexpected.push('worker'));
  page.on('popup',()=>unexpected.push('popup'));
  await page.addInitScript(()=>{
    const record=()=>document.documentElement?.setAttribute('data-delivery-attempt','yes');
    if('Notification' in window){
      window.Notification=new Proxy(Notification,{
        construct(){record();throw Error('Unexpected notification');},
        get(target,key){return key==='requestPermission'?record:Reflect.get(target,key);}
      });
    }
    if('serviceWorker' in navigator)navigator.serviceWorker.register=async()=>{
      record();throw Error('Unexpected service worker');
    };
  });
  await page.route('https://fixture.supabase.co/rest/v1/rpc/get_due_reminders',route=>{
    const items=tasks.filter(t=>t.title===title&&t.status==='open'&&t.reminder_at).map(t=>({
      ...t,project_id:owner,link:'#/projects/'+owner+'/tasks/'+t.id,occurrence_key:t.id+':1:1'
    }));
    return route.fulfill({json:{server_time:'2027-04-10T00:00:00Z',items,next_cursor:null}});
  });
  await page.goto(base());
  const noDelivery=async()=>{
    await expect(page.getByText(/\b(email|sms|push|text message|outbox|notify|notifications?)\b/i)).toHaveCount(0);
    await expect(page.locator('input[type=email],a[href^="mailto:"],a[href^="sms:"]')).toHaveCount(0);
  };
  await button(page,'New task').click();
  await noDelivery();
  await field(page,'Task title').fill(title);
  await when(page).fill('2027-04-09T14:30');
  await button(page,'Save task').click();
  await expect(page.getByRole('link',{name:'My reminders'})).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(Object.keys(app.writes[0].args).sort()).toEqual(['p_assignee_id','p_description','p_project_id',
    'p_project_version','p_reminder_at','p_request_id','p_task_id','p_task_version','p_title']);
  expect(app.writes[0].args.p_reminder_at).toBe('2027-04-09T14:30:00Z');
  await page.getByRole('link',{name:'My reminders'}).click();
  const link=page.getByRole('link',{name:title});
  await expect(link).toBeVisible();
  await noDelivery();
  await link.click();
  await button(page,'Mark complete').click();
  await form(page).getByRole('button',{name:'Mark complete'}).click();
  await expect(page.getByText('Completed',{exact:true})).toBeVisible();
  await page.getByRole('link',{name:'My reminders'}).click();
  await expect(page.getByText('No reminders due.')).toBeVisible();
  expect(app.writes.map(w=>w.name)).toEqual(['save_task','complete_task']);
  await expect(page.locator('html')).not.toHaveAttribute('data-delivery-attempt','yes');
  expect(unexpected).toEqual([]);
});
