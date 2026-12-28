import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AuthController } from '../../src/auth';
import { safeRoute, saveReturn, takeReturn, callbackURL, oauthResult } from '../../src/routes';
import { readConfig } from '../../src/config';
function storage() {
  const map = new Map<string,string>();
  return {getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}} as Storage;
}
function fixture() {
  const profile = {id:'user-id',display_name:'Fixture',timezone:'UTC'};
  const client = {
    rpc:vi.fn().mockResolvedValue({data:profile,error:null}),
    auth:{getSession:vi.fn().mockResolvedValue({data:{session:{access_token:'fixture',user:{id:profile.id,email:'tester@example.test'}}},error:null}),
      exchangeCodeForSession:vi.fn().mockResolvedValue({error:null}),
      onAuthStateChange:vi.fn().mockReturnValue({data:{subscription:{unsubscribe:vi.fn()}}}),
      signOut:vi.fn().mockResolvedValue({error:null}),
      signInWithOAuth:vi.fn().mockResolvedValue({data:{url:'https://test.supabase.co/auth/v1/authorize?provider=google'},error:null})}
  };
  const browser = {location:{href:'https://example.test/task-reminder/',origin:'https://example.test',hash:'',assign:vi.fn()},history:{replaceState:vi.fn()},sessionStorage:storage()};
  const auth = new AuthController(client as unknown as SupabaseClient,browser as unknown as Window,'/task-reminder/','https://test.supabase.co');
  return {auth,client,browser,profile};
}
describe('routes and public config',()=>{
  it.each(['//evil.test','https://evil.test','/\\evil.test','/%2f%2fevil.test','/projects?next=evil','/projects/../evil','/invite/a'])('rejects redirect input %s',input=>expect(safeRoute(input)).toBe('/projects'));
  it('retains invitation only as a local route with expiry',()=>{
    const s=storage(),route='/invite/'+'a'.repeat(43);saveReturn(s,route,1000);
    expect(takeReturn(s,1001)).toBe(route);expect(takeReturn(s,1001)).toBe('/projects');
    saveReturn(s,route,1000);expect(takeReturn(s,601001)).toBe('/projects');
  });
  it('uses both hosting bases and rejects arbitrary callback targets',()=>{
    expect(callbackURL('https://example.test','/')).toBe('https://example.test/');
    expect(callbackURL('https://example.test','/task-reminder/')).toBe('https://example.test/task-reminder/');
    expect(()=>callbackURL('https://example.test','//evil.test/')).toThrow();
  });
  it('detects callback cancellation and refuses implicit bearer tokens',()=>{
    expect(oauthResult('https://example.test/?error=denied').failed).toBe(true);
    expect(oauthResult('https://example.test/#access_token=fixture').failed).toBe(true);
    expect(oauthResult('https://example.test/?code=fixture').clean).toBe('https://example.test/');
  });
  it('rejects secret keys and credential URLs',()=>{
    expect(()=>readConfig({VITE_SUPABASE_URL:'https://test.supabase.co',VITE_SUPABASE_PUBLISHABLE_KEY:'sb_secret_bad'})).toThrow();
    expect(()=>readConfig({VITE_SUPABASE_URL:'https://user:password@example.test',VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture'})).toThrow();
  });
});
describe('authentication orchestration',()=>{
  it('authorizes a cached session through server bootstrap',async()=>{
    const {auth,client,profile}=fixture();await auth.start();
    expect(client.rpc).toHaveBeenCalledWith('bootstrap_profile');expect(auth.state.profile).toEqual(profile);
  });
  it('shows only the matching account email and clears it on sign-out',async()=>{
    const {auth}=fixture();await auth.start();
    expect(auth.state.email).toBe('tester@example.test');
    await auth.signOut();expect(auth.state.email).toBeUndefined();
  });
  it('suppresses stale identity after an account switch',async()=>{
    const {auth,client}=fixture();await auth.start();
    client.auth.getSession.mockResolvedValue({data:{session:{user:{id:'other',email:'other@example.test'}}}});
    await auth.refresh();expect(auth.state.email).toBeUndefined();expect(auth.state.profile).toBeNull();
  });
  it.each(['?error=access_denied&error_code=signup_disabled','#error=access_denied&error_code=signup_disabled'])('keeps closed registration guidance through refresh %s',async suffix=>{
    const {auth,browser}=fixture();browser.location.href+=suffix;await auth.start();await auth.refresh();
    expect(auth.state.phase).toBe('closed');expect(auth.state.email).toBeUndefined();
  });
  it('does not disclose cached identity when server validation fails',async()=>{
    const {auth,client}=fixture();client.rpc.mockResolvedValue({data:null,error:{message:'private internal details'}});
    await auth.start();expect(auth.state.profile).toBeNull();expect(auth.state.phase).toBe('error');
    expect(auth.state.message).not.toContain('private internal');
  });
  it('exchanges a callback once and restores only the safe route',async()=>{
    const {auth,client,browser}=fixture();browser.location.href+='?code=fixture';
    saveReturn(browser.sessionStorage,'/invite/'+'x'.repeat(43));
    await Promise.all([auth.start(),auth.start()]);
    expect(client.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(browser.history.replaceState).toHaveBeenLastCalledWith(null,'','https://example.test/task-reminder/#/invite/'+'x'.repeat(43));
  });
  it('canceled callback never exchanges or bootstraps',async()=>{
    const {auth,client,browser}=fixture();browser.location.href+='?error=access_denied';saveReturn(browser.sessionStorage,'/invite/'+'x'.repeat(43));await auth.start();
    expect(browser.history.replaceState).toHaveBeenCalledWith(null,'','https://example.test/task-reminder/#/invite/'+'x'.repeat(43));
    expect(client.rpc).not.toHaveBeenCalled();expect(auth.state.phase).toBe('error');
  });
  it('revokes application access before local Auth sign-out',async()=>{
    const {auth,client}=fixture();await auth.signOut();
    expect(client.rpc).toHaveBeenCalledWith('end_current_session');
    expect(client.rpc.mock.invocationCallOrder[0]).toBeLessThan(client.auth.signOut.mock.invocationCallOrder[0]);
    expect(client.auth.signOut).toHaveBeenCalledWith({scope:'local'});expect(auth.state.phase).toBe('signed-out');
  });
  it('retains ability to retry when server revocation fails',async()=>{
    const {auth,client}=fixture();client.rpc.mockResolvedValue({data:null,error:{message:'offline'}});
    await auth.signOut();expect(client.auth.signOut).not.toHaveBeenCalled();
    expect(auth.state.phase).toBe('error');expect(auth.state.profile).toBeNull();expect(auth.state.message).toContain('could not be confirmed');
  });
  it('reports Auth cleanup failure after application revocation honestly',async()=>{
    const {auth,client}=fixture();client.auth.signOut.mockResolvedValue({error:{message:'offline'}});
    await auth.signOut();expect(auth.state.message).toContain('cleanup could not be confirmed');
  });
  it('drops a late profile response after sign-out',async()=>{
    const {auth,client,profile}=fixture();let resolve!: (value:unknown)=>void;
    client.rpc.mockImplementation((name:string)=>name==='bootstrap_profile'?new Promise(r=>{resolve=r;}):Promise.resolve({error:null}));
    const refresh=auth.refresh();await vi.waitFor(()=>expect(resolve).toBeDefined());
    await auth.signOut();resolve({data:profile,error:null});await refresh;
    expect(auth.state.profile).toBeNull();expect(auth.state.phase).toBe('signed-out');
  });
  it('does not follow a compromised OAuth redirect',async()=>{
    const {auth,client,browser}=fixture();client.auth.signInWithOAuth.mockResolvedValue({data:{url:'https://evil.test/'},error:null});
    await auth.signIn();expect(browser.location.assign).not.toHaveBeenCalled();expect(auth.state.phase).toBe('error');
  });
  it('uses Google PKCE redirect with the deployment base path',async()=>{
    const {auth,client,browser}=fixture();await auth.signIn();
    expect(client.auth.signInWithOAuth).toHaveBeenCalledWith({provider:'google',options:{redirectTo:'https://example.test/task-reminder/',skipBrowserRedirect:true}});
    expect(browser.location.assign).toHaveBeenCalledTimes(1);
  });
});
