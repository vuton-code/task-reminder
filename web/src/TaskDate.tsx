const formatters=new Map<string,Intl.DateTimeFormat>();
export function TaskDate({value,zone}:{value:string;zone:string}) {
  let fmt=formatters.get(zone);
  if(!fmt){
    fmt=new Intl.DateTimeFormat('en-US',{timeZone:zone,month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
    formatters.set(zone,fmt);
  }
  return <time dateTime={value}>{fmt.format(new Date(value))}</time>;
}
