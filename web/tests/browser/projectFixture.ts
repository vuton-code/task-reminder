import type { Page } from '@playwright/test';
import type { Project, Member, Group } from '../../src/Workspace';

export const id=(n:number)=>n+'0000000-0000-4000-8000-000000000001';
export const owner=id(0),manager=id(1),regular=id(2);

export async function fixture(page:Page) {
  const projects:Project[]=['Studio launch','Field research','Product design'].map((name,i)=>({
    id:id(i),name,role:i===0?'owner':i===1?'manager':'member',can_invite:i<2,can_assign:i===0,
    version:4,created_at:'2026-11-18T12:00:00Z'
  }));
  const roster:Member[]=['Morgan Lee','Sam Rivera','Taylor Lin'].map((display_name,i)=>({
    membership_id:id(i+4),display_name,role:projects[i].role,version:2,can_invite:i<2,can_assign:i===0
  }));
  const groups:Group[]=[];
  const writes:{name:string;args:Record<string,unknown>}[]=[];
  const state={projects,roster,groups,writes,failure:''};
  await page.addInitScript(()=>{
    localStorage.setItem('sb-fixture-auth-token',JSON.stringify({
      access_token:'fixture',refresh_token:'fixture',expires_at:Math.floor(Date.now()/1000)+3600,
      user:{id:'fixture-id',email:'morgan@example.test'}
    }));
  });
  await page.route('https://fixture.supabase.co/**',async route=>{
    const req=route.request(),name=new URL(req.url()).pathname.split('/').pop()!;
    const args=req.postDataJSON()??{};
    const ok=(json:unknown)=>route.fulfill({json});
    if(name==='bootstrap_profile')return ok({id:'fixture-id',display_name:'Morgan Lee',timezone:'UTC'});
    if(name==='get_due_reminders')return ok({server_time:new Date().toISOString(),items:[],next_cursor:null});
    if(name==='list_projects')return ok(projects);
    if(name==='list_members')return ok(roster);
    if(name==='list_groups')return ok(groups);
    if(name==='end_current_session'||name==='logout')return route.fulfill({status:204});
    writes.push({name,args});
    if(state.failure)return route.fulfill({status:state.failure==='PT409'?409:500,json:{code:state.failure,message:'INTERNAL DETAIL'}});
    const p=projects.find(x=>x.id===args.p_project_id);
    const m=roster.find(x=>x.membership_id===args.p_membership_id);
    if(name==='create_project'){
      projects.push({...projects[0],id:id(3),name:args.p_name});return ok(id(3));
    }
    if(!p || args.p_project_version!==p.version || (m && m.version!==args.p_member_version))
      return route.fulfill({status:409,json:{code:'PT409'}});
    p.version++;
    switch(name){
      case 'change_member_role':
        Object.assign(m!,{role:args.p_role,can_assign:args.p_can_assign,can_invite:args.p_can_invite,version:m!.version+1});break;
      case 'remove_member':roster.splice(roster.indexOf(m!),1);break;
      case 'transfer_ownership':
        roster[0].role=p.role='manager';m!.role='owner';break;
      case 'create_group':
        groups.push({id:id(8),name:args.p_name,membership_ids:args.p_membership_ids,version:1});return ok(id(8));
      case 'update_group':
        if(args.p_group_id!==id(8)||args.p_group_version!==groups[0].version)return route.abort();
        Object.assign(groups[0],{name:args.p_name,membership_ids:args.p_membership_ids,version:2});return ok(id(8));
      case 'delete_group':
        if(args.p_group_id!==id(8)||args.p_group_version!==2)return route.abort();
        groups.pop();return ok(id(8));
      case 'leave_project':case 'delete_project':projects.splice(projects.indexOf(p),1);break;
      default:return route.abort();
    }
    return route.fulfill({status:204});
  });
  return state;
}
