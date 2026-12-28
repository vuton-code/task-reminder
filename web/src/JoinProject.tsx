import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { safeRoute } from './routes';

type Preview = {project_name:string; inviter_name:string};
type Props = {client:SupabaseClient; token:string; signedIn:boolean; signIn:()=>void};

export function JoinProject({client,token,signedIn,signIn}:Props) {
  const heading=useRef<HTMLHeadingElement>(null);
  const confirmation=useRef<HTMLDialogElement>(null);
  const [preview,setPreview]=useState<Preview>();
  const [phase,setPhase]=useState<'loading'|'ready'|'joining'|'unavailable'|'offline'|'denied'|'uncertain'>('loading');
  const [revision,retry]=useState(0);
  const active=useRef(false);

  useEffect(()=>{
    active.current=true;
    document.title='Project invitation | Projects Management Hub';
    heading.current?.focus();
    let ignore=false;
    async function load(){
      try {
        const {data,error}=await client.rpc('preview_invitation',{p_token:token})
          .abortSignal(AbortSignal.timeout(8000));
        if(ignore)return;
        if(error?.code==='42501'){setPhase('unavailable');return;}
        if(error || typeof data?.project_name!=='string' || typeof data.inviter_name!=='string')throw new Error();
        setPreview({project_name:data.project_name,inviter_name:data.inviter_name});
        setPhase('ready');
      } catch {if(!ignore)setPhase('offline');}
    }
    void load();
    return ()=>{ignore=true;active.current=false;};
  },[client,token,revision]);

  async function accept(){
    if(!confirmation.current?.open || !signedIn || phase!=='ready' || location.hash!=='#/invite/'+token)return;
    confirmation.current.close();
    setPhase('joining');
    try {
      const {data,error}=await client.rpc('accept_invitation',{p_token:token})
        .abortSignal(AbortSignal.timeout(8000));
      if(!active.current || location.hash!=='#/invite/'+token)return;
      if(error?.code==='42501'){setPhase('denied');return;}
      const path='/projects/'+data?.project_id;
      if(error || !data?.membership_id || path.split('/').length!==3 || safeRoute(path)!==path)throw new Error();
      location.replace('#'+path);
    } catch {if(active.current)setPhase('uncertain');}
  }

  return <main><section className="card join-project">
    <h1 ref={heading} tabIndex={-1}>Project invitation</h1>
    {phase==='loading' && <p role="status">Checking invitation…</p>}
    {phase==='offline' && <>
      <p role="alert">Couldn’t check this invitation. Check your connection and try again.</p>
      <button onClick={()=>{setPhase('loading');retry(n=>n+1);}}>Retry preview</button>
    </>}
    {(phase==='unavailable'||phase==='denied') && <div role="alert">
      <p>This invitation is unavailable. It may have expired, been canceled or already been used.</p>
      {phase==='denied' && <p>Check your verified Google email above. To switch accounts, sign out and reopen the original link with the invited account.</p>}
      <p>Check My projects if you already joined. Otherwise, ask the inviter for a new link.</p>
    </div>}
    {phase==='uncertain' && <p role="alert">We couldn’t confirm whether you joined. Check My projects before reopening the invitation.</p>}
    {preview && (phase==='ready'||phase==='joining') && <>
      <p><strong>{preview.inviter_name}</strong> invited you to join <strong>{preview.project_name}</strong>.</p>
      {signedIn ? <>
        <p>Check that the Google account above matches the invitation. Accepting adds you as a regular member.</p>
        <button type="button" aria-haspopup="dialog" disabled={phase==='joining'}
          onClick={()=>confirmation.current?.showModal()}>Accept invitation</button>
        <dialog ref={confirmation} aria-labelledby="join-title" aria-describedby="join-role">
          <h2 id="join-title">Join {preview.project_name}?</h2>
          <p id="join-role">You’ll join this project as a regular member.</p>
          <div className="actions">
            <button type="button" className="secondary" onClick={()=>confirmation.current?.close()}>Cancel</button>
            <button type="button" onClick={accept}>Confirm and join</button>
          </div>
        </dialog>
        {phase==='joining' && <p role="status">Joining project…</p>}
      </> : <p>Sign in with the invited Google account. You’ll choose whether to accept after signing in.</p>}
    </>}
    {signedIn ? <p><a href="#/projects">My projects</a></p> :
      <button onClick={signIn}>Continue with Google</button>}
  </section></main>;
}
