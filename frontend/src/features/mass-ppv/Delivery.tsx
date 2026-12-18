import { useEffect, useState } from "react";
import { CalendarClock, Send } from "lucide-react";

const pad = (n: number) => String(n).padStart(2, "0");
export function localMinute(d: Date) {
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join("-")+"T"+pad(d.getHours())+":"+pad(d.getMinutes());
}
export function displayTime(value: string) {
  return new Date(value).toLocaleString("en-US", {
    weekday:"short", month:"short", day:"numeric", year:"numeric",
    hour:"numeric",minute:"2-digit",hour12:true,timeZoneName:"short",
  });
}
export function useClock(active: boolean) {
  const [now,setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}
export function remaining(ms: number) {
  if (ms <= 0) return "Due · Refresh for delivery status";
  const minutes = Math.floor(ms/60000);
  const hours = Math.floor(minutes/60);
  return "In " + (hours>=24 ? Math.floor(hours/24)+"d " : "") +
    (hours ? hours%24+"h " : "") + minutes%60+"m "+Math.floor(ms/1000)%60+"s";
}
export function validTime(value: string, now: number) {
  const d = new Date(value);
  return d.getTime()>now && localMinute(d)===value;
}
type Props = { later:boolean; setLater:(value:boolean)=>void; value:string; setValue:(value:string)=>void; now:number; ready:boolean; onSend:()=>void };
export function Delivery({later,setLater,value,setValue,now,ready,onSend}:Props) {
  const tonight = new Date(now);
  tonight.setHours(20,0,0,0);
  const tomorrow = new Date(tonight);
  tomorrow.setDate(tomorrow.getDate()+1);
  return <fieldset className="mp-delivery">
    <legend>Delivery</legend>
    <div className="mp-modes">
      <button type="button" className="mp-primary" disabled={!ready || later} onClick={event=>{ if (event.currentTarget.form?.reportValidity()) onSend(); }}><Send size={15}/>Send Now</button>
      <button type="button" aria-expanded={later} onClick={()=>setLater(!later)}><CalendarClock size={15}/>{later?"Close schedule":"Schedule for Later"}</button>
    </div>
    {later && <>
      <div className="mp-presets">
        <button type="button" onClick={()=>setValue(localMinute(new Date(Date.now()+3600000)))}>In 1 hour</button>
        <button type="button" disabled={tonight.getTime()<=now} onClick={()=>setValue(localMinute(tonight))}>Tonight at 8 PM</button>
        <button type="button" onClick={()=>setValue(localMinute(tomorrow))}>Tomorrow at 8 PM</button>
      </div>
      <label>Date and time
        <input type="datetime-local" required min={localMinute(new Date(now))} value={value} onChange={e=>setValue(e.target.value)} />
      </label>
      <small>Local time · {Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_"," ")}</small>
      {value && (validTime(value,now) ? <strong>{displayTime(value)}</strong> : <small role="alert">Choose a valid future time.</small>)}
      <small>Fanvue checks list membership again at delivery.</small>
    </>}
  </fieldset>;
}
