import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { callbackURL } from './routes';

type Draft = {recipient_email:string; project_name:string; inviter_name:string; expires_at:string; token:string};

function Preview({draft,close}:{draft:Draft;close:()=>void}) {
  const [notice,report]=useState('');
  const [fallback,show]=useState('');
  const attempt=useRef(0);
  const manual=useRef<HTMLTextAreaElement>(null);
  const link=callbackURL(location.origin,import.meta.env.BASE_URL)+'#/invite/'+draft.token;
  const subject='Invitation to join '+draft.project_name.replace(/[\r\n]+/g,' ');
  const expiry=new Date(draft.expires_at).toUTCString();
  const message=[
    draft.inviter_name+' invited you to join '+draft.project_name+' in Projects Management Hub.',
    'Sign in with Google as '+draft.recipient_email+' and select Accept invitation.',
    link,'This invitation expires on '+expiry+'.'
  ].join('\n\n');

  useEffect(()=>{
    if(fallback){manual.current?.focus();manual.current?.select();}
  },[fallback]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>report(''),4000);
    return ()=>clearTimeout(timer);
  },[notice]);

  async function copy(label:string,text:string) {
    const current=++attempt.current;
    report('');show('');
    try {
      await navigator.clipboard.writeText(text);
      if(current===attempt.current)report(label+' copied.');
    } catch {
      if(current===attempt.current)show(text);
    }
  }
  return <div className="fields invitation">
    <h3 tabIndex={-1} ref={useRefHeading()}>Invitation draft</h3>
    <p>Send this draft yourself. Share the link only with the recipient.</p>
    <label>Recipient<input readOnly value={draft.recipient_email}/></label>
    <label>Subject<input readOnly value={subject}/></label>
    <label>Message<textarea readOnly rows={9} value={message}/></label>
    <label>Invitation link<input readOnly value={link}/></label>
    <p>Expires <time dateTime={draft.expires_at}>{expiry}</time></p>
    <div className="dialog-actions">
      <button type="button" onClick={()=>copy('Email',subject+'\n\n'+message)}>Copy email</button>
      <button type="button" onClick={()=>copy('Link',link)}>Copy link</button>
      <button type="button" className="secondary" onClick={close}>Close draft</button>
    </div>
    <div role="status">{notice || (fallback && 'Automatic copying failed. Select the text below and use Copy.')}</div>
    {fallback && <label>Copy manually<textarea ref={manual} readOnly rows={5} value={fallback}/></label>}
  </div>;
}

function useRefHeading(){
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>heading.current?.focus(),[]);
  return heading;
}

export function Invitation({client,projectId,refresh}:{client:SupabaseClient;projectId:string;refresh:()=>void}) {
  const [draft,setDraft]=useState<Draft>();
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const request=useRef<{email:string;id:string} | null>(null);
  async function create(email:string){
    if(busy)return;
    setBusy(true);setFailed(false);
    try {
      if(request.current?.email!==email)request.current={email,id:crypto.randomUUID()};
      const {data,error}=await client.rpc('create_invitation',{
        p_project_id:projectId,p_recipient_email:email,p_request_id:request.current.id
      }).abortSignal(AbortSignal.timeout(8000));
      if(error || data?.recipient_email!==email || !/^[a-f0-9]{64}$/.test(data.token) ||
        typeof data.project_name!=='string' || typeof data.inviter_name!=='string' ||
        !Number.isFinite(Date.parse(data.expires_at)))throw new Error();
      setDraft(data);
    } catch {setFailed(true);}
    finally {setBusy(false);}
  }
  if(draft)return <Preview draft={draft} close={()=>{setDraft(undefined);request.current=null;refresh();}}/>;
  return <form className="fields invitation" onSubmit={event=>{
    event.preventDefault();
    void create(String(new FormData(event.currentTarget).get('email')).trim().toLowerCase());
  }}>
    <h2>Invite a member</h2>
    <label>Recipient’s Google email<input name="email" type="email" required maxLength={254}
      autoComplete="off" readOnly={busy} onChange={()=>setFailed(false)}/></label>
    <p>You send the email yourself. The link expires seven days after creation.</p>
    <button disabled={busy}>{busy?'Creating draft…':'Create invitation draft'}</button>
    {failed && <p role="alert">Couldn’t load the draft. Check the address and your invitation permission, then retry.</p>}
  </form>;
}
