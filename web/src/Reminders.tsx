import {TaskDate} from './TaskDate';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {SupabaseClient} from '@supabase/supabase-js';

type Reminder = {
  id:string; project_id:string; title:string; link:string; occurrence_key:string;
  reminder_at:string; created_at:string; assigned_at:string|null; creator_name:string|null; version:number;
};
type Cursor = {reminder_at:string; id:string};
type Page = {items:Reminder[]; next_cursor:Cursor|null; server_time:string};
type Feed = {items:Reminder[]; more:boolean; stale:boolean};
const empty:Feed={items:[],more:false,stale:false};

export function useReminders(client:SupabaseClient, expanded:boolean){
  const [feed,setFeed]=useState<Feed>();
  const pages=useRef(1);
  const wasExpanded=useRef(expanded);
  const refresh=useRef(()=>{});
  useEffect(()=>{
    let disposed=false;
    let pending=false;
    let active:AbortController|undefined;
    let timer:number|undefined;
    const available=()=>!disposed && document.visibilityState==='visible' && navigator.onLine;
    const stale=()=>setFeed(old=>old?.stale?old:{...old??empty,stale:true});

    async function poll(){
      if(active||!available())return;
      const request=new AbortController();
      active=request;
      const items=new Map<string,Reminder>();
      let cursor:Cursor|null=null;
      try{
        for(let i=0;i<pages.current;i++){
          const args:Record<string,string>=cursor?{p_after_at:cursor.reminder_at,p_after_id:cursor.id}:{};
          const {data,error,status}=await client.rpc('get_due_reminders',args)
            .abortSignal(AbortSignal.any([request.signal,AbortSignal.timeout(8000)]));
          if(request.signal.aborted||!available())return;
          if(status===401||status===403||error?.code==='42501'){
            pages.current=1;
            setFeed({...empty,stale:true});
            return;
          }
          const page:Page=data;
          if(error||!Array.isArray(page?.items)||!page.server_time)throw Error();
          for(const item of page.items){
            if(!item.id||!item.occurrence_key||item.link!=='#/projects/'+item.project_id+'/tasks/'+item.id)throw Error();
            if(!items.has(item.id))items.set(item.id,item);
          }
          cursor=page.next_cursor;
          if(!cursor){pages.current=i+1;break;}
        }
        const next=[...items.values()];
        setFeed(old=>old&&!old.stale&&old.more===!!cursor&&old.items.length===next.length&&
          old.items.every((row,i)=>row.occurrence_key===next[i].occurrence_key&&row.version===next[i].version&&
            row.creator_name===next[i].creator_name)?old:{items:next,more:!!cursor,stale:false});
      }catch{
        if(!request.signal.aborted)stale();
      }finally{
        active=undefined;
        if(pending&&available()){pending=false;void poll();}
      }
    }

    function reconcile(){
      window.clearInterval(timer);
      pending=false;
      active?.abort();
      if(!available()){
        if(!navigator.onLine)stale();
        return;
      }
      // An aborted transport can still resolve. Wait for it before starting its replacement.
      if(active)pending=true;
      else void poll();
      timer=window.setInterval(poll,2000);
    }
    refresh.current=reconcile;
    for(const event of ['focus','online','offline','pageshow'])window.addEventListener(event,reconcile);
    document.addEventListener('visibilitychange',reconcile);
    reconcile();
    return ()=>{
      disposed=true;
      window.clearInterval(timer);
      active?.abort();
      for(const event of ['focus','online','offline','pageshow'])window.removeEventListener(event,reconcile);
      document.removeEventListener('visibilitychange',reconcile);
    };
  },[client]);
  useLayoutEffect(()=>{
    if(wasExpanded.current===expanded)return;
    wasExpanded.current=expanded;
    if(expanded){
      // Access may have changed while the user was reading a task.
      setFeed(undefined);
      refresh.current();
    }else if(pages.current>1){
      pages.current=1;
      refresh.current();
    }
  },[expanded]);
  return {feed,refresh:()=>refresh.current(),more:()=>{pages.current++;refresh.current();}};
}

export function Reminders({feed,more,zone}:Pick<ReturnType<typeof useReminders>,'feed'|'more'> & {zone:string}){
  return <>
    <nav aria-label="Breadcrumb"><a href="#/projects">My projects</a></nav>
    <h1 tabIndex={-1}>My reminders</h1>
    {!feed ? <p role="status">Loading reminders…</p> : <>
      {feed.stale ? <p role="status">Reminders may be out of date. Check your connection or access.</p> :
        !feed.items.length && <p>No reminders due.</p>}
      <ul className="reminders">{feed.items.map(item=><li className="panel" key={item.occurrence_key}>
        <a href={item.link}>{item.title}</a>
        <dl>
          <div><dt>Due</dt><dd><TaskDate value={item.reminder_at} zone={zone}/></dd></div>
          {item.created_at && <div><dt>Created</dt><dd><TaskDate value={item.created_at} zone={zone}/></dd></div>}
          {item.creator_name?.trim() && <div><dt>Assigned by</dt><dd>{item.creator_name}</dd></div>}
          {item.assigned_at && <div><dt>Assigned</dt><dd><TaskDate value={item.assigned_at} zone={zone}/></dd></div>}
        </dl>
      </li>)}</ul>
      {feed.more && <button className="secondary" onClick={more}>Show more</button>}
    </>}
  </>;
}
