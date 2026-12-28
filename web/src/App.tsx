import { JoinProject } from './JoinProject';
import { safeRoute } from './routes';
import { Workspace } from './Workspace';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { AuthController } from './auth';
function subscribeRoute(update:()=>void){
  window.addEventListener('hashchange',update);
  return ()=>window.removeEventListener('hashchange',update);
}
const currentRoute=()=>safeRoute(location.hash.slice(1));

export function App({ auth, client }: { auth: AuthController; client: SupabaseClient }) {
  const state = useSyncExternalStore(auth.subscribe, auth.snapshot);
  const route=useSyncExternalStore(subscribeRoute,currentRoute);
  const invitation=route.startsWith('/invite/') && (state.phase==='signed-out'||state.phase==='ready');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    void auth.start();
    const refresh = () => { if (document.visibilityState === 'visible') void auth.refresh(); };
    window.addEventListener('online', refresh); window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 10_000);
    return () => { clearInterval(timer); window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [auth]);
  useEffect(() => {
    if (!invitation && state.phase !== 'ready') document.title = 'Sign in | Projects Management Hub';
    if (state.phase === 'ready' || state.phase === 'signed-out' || state.phase === 'closed') heading.current?.focus();
  }, [state.phase,invitation]);
  return <><header className={state.phase==='ready'?'signed-in':undefined}><a className="brand" href="#/projects"><span aria-hidden="true" className="mark">✓</span>Projects Management Hub</a>
    {state.profile && <span className="identity"><span aria-hidden="true" className="avatar">{state.profile.display_name.slice(0,1)}</span>
      <span className="account-details"><strong>{state.profile.display_name}</strong>
        <span className="account-email">{state.email}</span></span></span>}
    {state.phase==='ready' && <button className="secondary" onClick={()=>void auth.signOut()}>Sign out</button>}</header>
    {invitation ? <JoinProject key={route+':'+(state.profile?.id??'anonymous')} client={client} token={route.slice(8)} signedIn={state.phase==='ready'} signIn={()=>void auth.signIn()}/> :
    state.phase==='ready' && state.profile ? <Workspace key={state.profile.id} client={client} revision={state.profile}/> :
    <main><section className="card"><h1 ref={heading} tabIndex={-1} aria-describedby={state.phase === 'closed' ? 'account-message' : undefined}>
        {state.phase === 'closed' ? 'Registration is closed' : 'Welcome back'}</h1>
      <p id="account-message" role={state.phase === 'closed' ? undefined : state.phase === 'error' ? 'alert' : 'status'}>{state.message}</p>
      {state.phase === 'loading' ? <><p>Checking your session…</p><progress aria-label="Checking your session" /></> :
        <>{state.phase !== 'closed' && <p>Use your Google account to sign in.</p>}<button onClick={() => void auth.signIn()}>Continue with Google</button>
          {state.phase === 'error' && <div className="actions"><button className="secondary" onClick={() => void auth.refresh()}>Retry access check</button><button className="secondary" onClick={() => void auth.signOut()}>Sign out</button></div>}
          <p><a href="https://accounts.google.com/signin/recovery" rel="noreferrer">Recover your Google account</a></p></>}
    </section></main>}<footer>Personal pilot · Website reminders only</footer></>;
}
