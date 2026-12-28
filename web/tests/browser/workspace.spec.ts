import { test,expect,type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {fixture,id,owner,manager,regular} from './projectFixture';
const url='#/projects/';
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const submit=(page:Page,name:string)=>page.getByRole('dialog').getByRole('button',{name,exact:true}).click();
const go=(page:Page,section:string)=>page.getByRole('navigation',{name:'Project sections'}).getByText(section).click();

test('dashboard, search, role filter, keyboard, empty state and creation retry',async({page,browserName})=>{
  const state=await fixture(page);await page.goto('/');
  await expect(page.locator('.project-card')).toHaveCount(3);
  if(browserName==='chromium'){
    await page.screenshot({path:'../artifacts/pilot/projects.png'});
    expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
  }
  await page.getByLabel('Filter by role').selectOption('manager');
  await expect(page.locator('.project-card')).toHaveText([/Field researchManager/]);
  await page.getByLabel('Search projects').fill('Studio');
  await expect(page.getByText('No matching projects')).toBeVisible();
  await button(page,'New project').focus();await page.keyboard.press('Enter');
  await expect(page.getByLabel('Project name')).toBeFocused();
  await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button(page,'New project')).toBeFocused();
  await button(page,'New project').click();
  await page.getByLabel('Project name').fill('New workspace');
  state.failure='connection';await submit(page,'Create project');
  await expect(page.getByRole('alert')).toContainText('Could not confirm');
  await expect(page.getByLabel('Project name')).toHaveValue('New workspace');
  state.failure='';await submit(page,'Create project');
  await expect(page.locator('h1')).toHaveText('New workspace');
  expect(state.writes[0].args.p_request_id).toEqual(state.writes[1].args.p_request_id);
  await page.getByText('My projects',{exact:true}).click();
  await expect(page.locator('.project-card')).toHaveCount(4);
});

test('owner promotes, delegates independently, demotes and removes',async({page})=>{
  const state=await fixture(page);await page.goto('/'+url+owner);
  await expect(page.locator('.person')).toHaveCount(3);
  if(test.info().project.name==='chromium'){
    await page.screenshot({path:'../artifacts/pilot/members.png'});
    expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
  }
  await button(page,'Manage Taylor Lin').click();
  await page.getByLabel('Project role').selectOption('manager');
  await page.getByLabel('Assign tasks').check();await submit(page,'Save changes');
  await expect(page.locator('li').filter({hasText:'Taylor Lin'})).toContainText('Assign tasks');
  expect(state.writes[0].args).toMatchObject({p_role:'manager',p_can_assign:true,p_can_invite:false,p_project_id:owner,p_membership_id:id(6)});
  await button(page,'Manage Taylor Lin').click();await page.getByLabel('Project role').selectOption('member');
  await submit(page,'Save changes');
  await expect(page.locator('li').filter({hasText:'Taylor Lin'})).toContainText('Member access');
  expect(state.writes[1].args).toMatchObject({p_role:'member',p_can_assign:false,p_can_invite:false});
  await button(page,'Manage Taylor Lin').click();await submit(page,'Remove member');
  await expect(page.getByText(/lose access immediately/)).toBeVisible();
  expect(state.writes).toHaveLength(2);await submit(page,'Remove member');
  await expect(button(page,'Manage Taylor Lin')).toHaveCount(0);
});

test('transfer to an existing manager immediately removes owner controls',async({page})=>{
  const state=await fixture(page);await page.goto('/'+url+owner);
  await button(page,'Manage Sam Rivera').click();await submit(page,'Transfer ownership');
  await expect(page.getByText(/become a manager/)).toBeVisible();await submit(page,'Transfer ownership');
  await expect(page.getByText(/Your permissions/)).toBeVisible();
  await expect(page.getByRole('button',{name:/Manage /})).toHaveCount(0);
  expect(state.writes[0].name).toBe('transfer_ownership');
});

test('group lifecycle, membership choices, narrow layout and navigation',async({page,browserName})=>{
  const state=await fixture(page);await page.setViewportSize({width:360,height:800});await page.goto('/'+url+owner);
  await go(page,'Groups');await button(page,'New group').click();
  await expect(page.getByLabel('Morgan Lee (Owner)')).toBeVisible();
  await expect(page.getByLabel('Sam Rivera (Manager)')).toBeVisible();
  await page.getByLabel('Group name').fill('Research');await page.getByLabel('Taylor Lin (Member)').check();
  if(browserName==='chromium'){
    await page.screenshot({path:'../artifacts/pilot/groups-mobile.png'});
    expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
  }
  await submit(page,'Create group');await expect(page.getByText('Taylor Lin (Member)')).toBeVisible();
  await button(page,'Edit Research').click();await page.getByLabel('Group name').fill('Delivery');
  await page.getByLabel('Taylor Lin').uncheck();await page.getByLabel('Sam Rivera').check();
  await submit(page,'Save changes');await expect(button(page,'Edit Delivery')).toBeVisible();
  expect(state.groups[0].membership_ids).toEqual([id(5)]);
  await expect(page.getByText('Sam Rivera (Manager)')).toBeVisible();
  await page.reload();await button(page,'Edit Delivery').click();await submit(page,'Delete group');
  await submit(page,'Delete group');await expect(page.getByText('No groups yet.')).toBeVisible();
  await go(page,'Members');await expect(page.locator('.person')).toHaveCount(3);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('manager and member get read-only controls and can leave',async({page})=>{
  const state=await fixture(page);
  for(const pid of [manager,regular]){
    await page.goto('/'+url+pid);await expect(page.locator('.person')).toHaveCount(3);
    await expect(page.getByRole('button',{name:/Manage /})).toHaveCount(0);
    await go(page,'Groups');await expect(page.getByText('No groups yet.')).toBeVisible();
    await expect(button(page,'New group')).toHaveCount(0);
    await go(page,'Settings');await expect(button(page,'Delete project')).toHaveCount(0);
    await button(page,'Leave project').click();await submit(page,'Leave project');
    await expect(page.locator('h1')).toHaveText('My projects');
  }
  expect(state.writes.map(x=>x.name)).toEqual(['leave_project','leave_project']);
});

test('stale roles, exact delete confirmation and old links',async({page})=>{
  const state=await fixture(page);await page.goto('/'+url+owner);
  await button(page,'Manage Sam Rivera').click();state.failure='PT409';await submit(page,'Save changes');
  await expect(page.getByRole('alert')).toContainText('Refresh before continuing');
  state.failure='';await submit(page,'Refresh project');await go(page,'Settings');
  await button(page,'Delete project').click();
  await page.getByRole('textbox').fill('studio launch');await submit(page,'Delete project');
  await expect(page.getByRole('alert')).toContainText('exactly');expect(state.writes).toHaveLength(1);
  await page.getByRole('textbox').fill('Studio launch');await submit(page,'Delete project');
  await expect(page.locator('h1')).toHaveText('My projects');
  await page.goto('/'+url+owner);await expect(page.locator('h1')).toHaveText('Page unavailable');
  await expect(page.getByText('Studio launch')).toHaveCount(0);
  await expect(page.locator('.person')).toHaveCount(0);
});

test('loss of access clears the roster and an open editor on refresh',async({page})=>{
  const state=await fixture(page);
  await page.goto('/'+url+owner);
  await button(page,'Manage Sam Rivera').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  state.projects.shift();
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.locator('h1')).toHaveText('Page unavailable');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Sam Rivera')).toHaveCount(0);
  expect(state.writes).toHaveLength(0);
});

test('empty dashboard and keyboard navigation to a read-only project',async({page})=>{
  const state=await fixture(page);
  await page.goto('/');
  const link=page.getByRole('link',{name:/Product design/});
  await expect(page.locator('h1')).toBeFocused();
  await link.focus();await expect(link).toBeFocused();await page.keyboard.press('Enter');
  await expect(page.locator('h1')).toHaveText('Product design');
  await expect(page.locator('h1')).toBeFocused();
  await page.goBack();await expect(page.locator('h1')).toHaveText('My projects');
  state.projects.length=0;
  await page.reload();await expect(page.getByText('Create your first project')).toBeVisible();
  await expect(button(page,'New project')).toBeEnabled();
});
