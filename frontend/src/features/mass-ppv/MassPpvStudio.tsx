import { createPortal } from "react-dom";
import { BundleTeaserEditor, type SelectiveBlurSavePayload } from "../asset-library/BundleTeaserEditor";
import "../asset-library/asset-library.css";
import "../photoshoot-gallery/photoshoot-gallery.css";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { AudienceBuilder, describe, type Audience as List } from "./AudienceBuilder";
import { Ellipsis, X, Pencil, Plus, Check, MessageCircle, RadioTower, RefreshCw, Send, Trash2 } from "lucide-react";
import { Delivery, displayTime, remaining, useClock, validTime } from "./Delivery";
import { PageHeader } from "../../shared/ui/PageHeader";
import "./mass-ppv.css";
import "./library.css";

const base = "/api/v1/mass-ppv";
type Media = { id: string; video: boolean };
type Fan = {uuid:string; displayName:string; handle:string};
type Data = { always?:Fan[]; account: number; media: Media[]; freeMedia?: Media[]; lists: List[]; blocked: string; warning: string; folder: string };
type Review = { token: string; count: number; removed: number; blocked: string };
type Entry = { mode?: "free"|"paid"; replyCount?: number; thumbnails?: string[]; uuid: string; name?: string; text?: string; status: string; price?: number; scheduledAt?: string;
  createdAt?: string; publishedAt?: string; recipientCount?: number; purchaseCount?: number; totalRevenue?: number;
  viewCount?: number; files: string[]; mediaUuids?: string[]; audience?: string[]; includedLists?: Record<string,string[]>; excludedLists?: Record<string,string[]> };
type History = { items: Entry[]; pending: string[] };
type Receipt = { uuid: string; status?: string; recipientCount?: number };
async function api<T>(path: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  const response = await fetch(base + path, { cache: "no-store", method: body ? "POST" : "GET",
    headers: { "X-PPV-Studio": "1", ...(form ? {} : { "Content-Type": "application/json" }) },
    body: form ? body : JSON.stringify(body) });
  const data = await response.json().catch(() => null);
  if (!data || !response.ok) throw new Error(typeof data?.detail === "string" ? data.detail : "Request failed. Check campaign history before retrying a submission.");
  return data;
}
const money = (n?: number) => n == null ? "—" : "$" + (n / 100).toFixed(2);
const rate = (n?: number, total?: number) => !total || n == null ? "—" : (100*n/total).toFixed(1) + "%";
const toggle = (a: string[], id: string) => a.includes(id) ? a.filter(k => k !== id) : [...a,id];
const src = (a: number, id: string, free: boolean) => base + "/media/" + encodeURIComponent(id) + "?account=" + a + (free ? "&mode=free" : "");
function Tile({account, item, free=false, controls=false}: {account:number; item:Media; free?:boolean; controls?:boolean}) {
  return item.video ? <video controls={controls} preload="metadata" src={src(account,item.id,free)} /> :
    <img loading="lazy" src={src(account,item.id,free)} alt={"Staged image " + item.id.slice(0,8)} />;
}
function PaidMediaPicker({account,items,limit,onCancel,onAdd}:{
  account:number; items:Media[]; limit:number; onCancel:()=>void; onAdd:(items:Media[])=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [chosen,setChosen]=useState<string[]>([]);
  useEffect(()=>{dialog.current?.showModal();},[]);
  return <dialog ref={dialog} className="mp-paid-picker" aria-label="Mass PPV Library" onCancel={onCancel}>
    <h2>Mass PPV Library</h2>
    <small>{items.length?"Select images and videos to add to this bundle.":"No more files available. Stage more media in the Mass PPV Library."}</small>
    <div className="mp-grid">{items.map(item=>
      <button key={item.id} type="button" aria-label={"Select "+item.id} aria-pressed={chosen.includes(item.id)}
        disabled={chosen.length>=limit && !chosen.includes(item.id)}
        onClick={()=>setChosen(ids=>toggle(ids,item.id))}>
        <Tile account={account} item={item}/>{chosen.includes(item.id)&&<Check/>}
      </button>)}</div>
    <footer className="mp-row">
      <button type="button" onClick={onCancel}>Cancel</button>
      <button type="button" className="mp-primary" disabled={!chosen.length}
        onClick={()=>onAdd(items.filter(item=>chosen.includes(item.id)))}>Add selected ({chosen.length})</button>
    </footer>
  </dialog>;
}
function Reports({data, history, tab, onCancel}: {data: Data; history:History; tab:string; onCancel:(row:Entry)=>void}) {
  const now = useClock(tab==="Scheduled");
  const [query,setQuery] = useState("");
  const [filter,setFilter] = useState("all");
  const rows = history.items.filter(r => (tab === "Scheduled" ? r.status === "SCHEDULED" : r.status !== "SCHEDULED")
    && (filter==="all" || filter===(r.price?"paid":"free")) && [r.name,r.text,r.uuid].join(" ").toLowerCase().includes(query.toLowerCase()));
  if (tab==="Scheduled") rows.sort((a,b)=>Date.parse(a.scheduledAt||"")-Date.parse(b.scheduledAt||""));
  const paidRows = rows.filter(r=>r.price);
  const recipients = rows.reduce((sum,r)=>sum+(r.recipientCount??0),0);
  const views = rows.reduce((sum,r)=>sum+(r.viewCount??0),0);
  const stats = [["Recipients", recipients], ["Views", views], ["View rate", rate(views,recipients)]];
  if (rows.length && rows.every(r=>r.replyCount!=null))
    stats.push(["Replies",rows.reduce((sum,r)=>sum+(r.replyCount??0),0)]);
  if (paidRows.length) {
    const purchases = paidRows.reduce((sum,r)=>sum+(r.purchaseCount??0),0);
    const revenue = paidRows.reduce((sum,r)=>sum+(r.totalRevenue??0),0);
    const reach = paidRows.reduce((sum,r)=>sum+(r.recipientCount??0),0);
    const paidViews = paidRows.reduce((sum,r)=>sum+(r.viewCount??0),0);
    stats.push(["Purchases",purchases],["Revenue",money(revenue)],["Paid purchase rate",rate(purchases,reach)],
      ["Per paid recipient",reach?money(revenue/reach):"—"],["Per paid view",paidViews?money(revenue/paidViews):"—"]);
  }
  function names(lists?: Record<string,string[]>) {
    return Object.values(lists ?? {}).flat().map(id=>data.lists.find(l=>l.id.endsWith(":"+id))?.name ?? id).join(", ");
  }
  return <>
    {history.pending.map((n,i)=><p role="alert" key={i}>Unconfirmed submission · {n}. Verify delivery before sending again.</p>)}
    <div className="mp-row"><input type="search" aria-label="Search campaigns" placeholder="Search campaigns" value={query} onChange={e=>setQuery(e.target.value)} />
      <select aria-label="Broadcast type" value={filter} onChange={e=>setFilter(e.target.value)}>
        <option value="all">All broadcasts</option><option value="paid">Paid PPV</option><option value="free">Free Message</option>
      </select><span>{rows.length} campaigns</span></div>
    {tab==="Analytics" && <div className="mp-stats">{stats.map(([label,value])=>
      <div key={label}>{label}<strong>{value}</strong></div>)}</div>}
    {rows.length===0 && <p>No matching campaigns.</p>}
    {rows.map(r=>r.status==="SCHEDULED" && r.scheduledAt ?
      <article className="mp-card mp-scheduled" key={r.uuid}>
        <div className="mp-row"><h2>{r.name || "Fanvue broadcast"} · {r.price ? money(r.price) : "Free Message"}</h2><strong>Scheduled</strong></div>
        <strong>{displayTime(r.scheduledAt)}</strong>
        <p>{remaining(Date.parse(r.scheduledAt)-now)}</p>
        <p>{r.text}</p>
        <div className="mp-grid">
          {r.files.map(id=><Tile free={r.mode==="free"} key={id} account={data.account} item={{id,video:/\.(mp4|webm|mov)$/i.test(id)}} controls />)}
          {r.thumbnails?.map(url=><img key={url} src={url} referrerPolicy="no-referrer" alt="Scheduled attachment" loading="lazy"/>)}
        </div>
        <p>Audience · {r.audience?.join(", ") || names(r.includedLists) || "Unavailable"}</p>
        {names(r.excludedLists) && <p>Excluded · {names(r.excludedLists)}</p>}
        <div className="mp-row"><small>{r.mediaUuids?.length ?? r.files.length} attachments · {r.uuid}</small>
          <button disabled={!(Date.parse(r.scheduledAt)-now>60000)} onClick={()=>onCancel(r)}>Cancel broadcast</button></div>
        {Date.parse(r.scheduledAt)-now<=60000 && <small>Cancellation closes one minute before delivery.</small>}
      </article> : <details className="mp-card" key={r.uuid}><summary><strong>{r.name || r.text?.slice(0,65) || "Fanvue broadcast"}</strong>
      <span>{new Date(r.publishedAt || r.scheduledAt || r.createdAt || 0).toLocaleString()} · {r.status} · {r.price ? money(r.price) : "Free Message"}</span></summary>
      <p>{r.text}</p><p>Audience · {r.audience?.join(", ") || names(r.includedLists) || "Unavailable"}</p>
      {names(r.excludedLists) && <p>Excluded · {names(r.excludedLists)}</p>}
      <p>{r.recipientCount??"—"} recipients · {r.viewCount??"—"} views{r.replyCount!=null && <> · {r.replyCount} replies</>}{!!r.price && <> · {r.purchaseCount??"—"} purchases · {rate(r.purchaseCount,r.recipientCount)} conversion · {money(r.totalRevenue)} revenue</>}</p>
      <div className="mp-grid">{r.files.map(id=><Tile free={r.mode==="free"} key={id} account={data.account} item={{id,video:/\.(mp4|webm|mov)$/i.test(id)}} controls />)}</div>
      <small>{r.mediaUuids?.length ?? r.files.length} attachments · {r.uuid}</small></details>)}
  </>;
}

function ListActions({list,refresh,edit,remove}:{
  list:List; refresh:()=>void; edit:()=>void; remove:()=>void;
}) {
  const [open,setOpen]=useState(false);
  const [above,setAbove]=useState(false);
  const wrapper=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if (!open) return;
    function dismiss(event:Event) {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown",dismiss);
    document.addEventListener("focusin",dismiss);
    return ()=>{
      document.removeEventListener("pointerdown",dismiss);
      document.removeEventListener("focusin",dismiss);
    };
  },[open]);
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  return <div className="mp-actions" ref={wrapper} onKeyDown={e=>{
    if (open && e.key==="Escape") {e.preventDefault();close();}
  }}>
    <button type="button" ref={trigger} aria-expanded={open} aria-label={"List actions for "+list.name}
      title="List actions" onClick={e=>{
        const bounds=e.currentTarget.getBoundingClientRect();
        const below=window.innerHeight-bounds.bottom;
        setAbove(below<(list.rules?170:75) && bounds.top>below);
        setOpen(!open);
      }}><Ellipsis size={16} aria-hidden="true"/></button>
    {open && <div role="group" aria-label="List actions" className={"mp-action-menu"+(above?" mp-above":"")}>
      {list.rules && <>
        <button type="button" onClick={()=>{close();refresh();}}><RefreshCw size={15}/>Refresh List</button>
        <button type="button" onClick={()=>{close();edit();}}><Pencil size={15}/>Edit List</button>
      </>}
      <button type="button" className="mp-delete" onClick={()=>{close();remove();}}>
        <Trash2 size={15}/>Delete List
      </button>
    </div>}
  </div>;
}

export function MassPpvStudio() {
  const [data,setData]=useState<Data>();
  const [tab,setTab]=useState("Create");
  const [history,setHistory]=useState<History>();
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const location=useLocation();
  const initialSelection=useRef<string[]>(location.state?.massPpvIds ?? []);
  const [free,setFree] = useState(location.state?.free === true);
  const media = (free ? data?.freeMedia : data?.media) ?? [];
  const [selected,setSelected]=useState<string[]>([]);
  const [preview,setPreview]=useState<{id:string;source?:string;mask?:SelectiveBlurSavePayload}>();
  const [editing,setEditing]=useState("");
  const teaser = preview?.id ?? "";
  const paidOptions = media.filter(item=>item.id!==teaser);
  const allPaid = selected.length===paidOptions.length;
  const [picker,setPicker]=useState<Media[]>();
  const positions = new Map(selected.map((id,index)=>[id,index]));
  const displayedMedia = free ? media : [...paidOptions].sort((a,b)=>
    (positions.get(a.id) ?? selected.length) - (positions.get(b.id) ?? selected.length));
  const tooMany = !free && selected.length + Number(!!teaser)>2000;
  useEffect(()=>{
    if (!editing) return;
    const app = document.getElementById("root");
    if (!app || app.inert) return;
    app.inert = true;
    document.querySelector<HTMLButtonElement>(".bundle-teaser-editor[data-broadcast] button")?.focus();
    return ()=>{ app.inert = false; };
  },[editing]);
  const priorMask = editing === preview?.source ? preview.mask : undefined;
  const teaserTile = !free && data && preview && (
    <div className="mp-teaser">
    <a href={src(data.account,preview.id,false)} target="_blank" rel="noreferrer" title="Open teaser">
      <img src={src(data.account,preview.id,false)} alt="Teaser visible before purchase"/>
      <span>Teaser</span>
    </a>
    <button type="button" aria-label="Remove teaser" title="Remove teaser" onClick={resetPreview}><X size={16}/></button>
  </div>
  );
  function resetPreview() { setEditing(""); setPreview(undefined); }
  const [text,setText]=useState("");
  const [price,setPrice]=useState("");
  const [later,setLater]=useState(false);
  const [cancelling,setCancelling]=useState<Entry>();
  const [deleting,setDeleting]=useState<List>();
  const memberDialog=useRef<HTMLDialogElement>(null);
  const [viewing,setViewing]=useState<List>();
  const [memberRows,setMemberRows]=useState<Fan[]>();
  const [memberError,setMemberError]=useState("");
  const [memberSearch,setMemberSearch]=useState("");
  const memberRequest=useRef(0);
  const listDialog=useRef<HTMLDialogElement>(null);
  const cancelDialog=useRef<HTMLDialogElement>(null);
  const now=useClock(later || !!cancelling);
  const [scheduled,setScheduled]=useState("");
  const [building,setBuilding]=useState<{editing?:List}>();
  const [include,setInclude]=useState<string[]>([]);
  const [once,setOnce] = useState<Fan[]>([]);
  const [search,setSearch] = useState("");
  const [people,setPeople] = useState<{key:string; fans:Fan[]; error?:string}>();
  const always = data?.always ?? [];
  const audienceKey = data?.always && include.length ? JSON.stringify([data.account,include]) : "";
  useEffect(()=>{
    setPeople(undefined);
    if (!audienceKey || !data) return;
    let cancelled=false;
    const timer=setTimeout(()=>{
      api<Fan[]>("/recipients",{account:data.account,include}).then(fans=>{
        if (!cancelled) {
          setPeople({key:audienceKey,fans});
          if (include.length===1 && include[0]?.startsWith("rule:"))
            setData(old=>old && {...old,lists:old.lists.map(l=>l.id===include[0]?{...l,count:fans.length}:l)});
        }
      }).catch(e=>{
        if (!cancelled) setPeople({key:audienceKey,fans:[],error:e.message});
      });
    },250);
    return ()=>{ cancelled=true; clearTimeout(timer); };
  },[audienceKey,include,data?.account]);
  const fans = people?.key===audienceKey && !people.error ? people.fans : undefined;
  const omitted = new Set([...always,...once].map(f=>f.uuid));
  const recipients = fans?.filter(f=>!omitted.has(f.uuid));
  const query = search.trim().replace(/^@/,"").toLowerCase();
  const matches = recipients?.filter(f=>[f.displayName,f.handle].some(name=>name.toLowerCase().includes(query)));
  async function changeAlways(fan:Fan,enabled:boolean) {
    if (!data || busy) return;
    await run("Saving exclusions",async()=>{
      const saved=await api<Fan[]>("/always-exclude",{account:data.account,fan,enabled});
      setData({...data,always:saved});
      setOnce(old=>old.filter(f=>f.uuid!==fan.uuid));
      setSearch("");
    });
  }
  const [approval,setApproval]=useState("");
  const submitting=useRef(false);
  const cents=Math.round(Number(price)*100);
  const valid = !later || validTime(scheduled, now);
  const verb=later?"SCHEDULE":"SEND";
  async function run(label:string, job:()=>Promise<void>) {
    setBusy(label); setError(""); setNotice("");
    try { await job(); } catch(e) { setError(e instanceof Error ? e.message : "Unable to complete request."); }
    finally { setBusy(""); }
  }
  function openPaidLibrary() {
    if (!data || busy || free) return;
    void run("Loading Mass PPV Library",async()=>{
      const library=await api<Pick<Data,"account"|"media">>("/library?mode=paid");
      if (library.account!==data.account) throw new Error("Account changed. Refresh Broadcast Studio.");
      setPicker(library.media.filter(item=>item.id!==teaser && !positions.has(item.id)));
    });
  }
  function clear() {
    setOnce([]); setSearch(""); setText(""); setPrice(""); setSelected([]); resetPreview(); setScheduled(""); setLater(false); setInclude([]);
  }
  function load() {
    void run("Loading studio",async()=>{
      const result=await api<Data>("").catch(async (error): Promise<Data> => {
        // Draft locally during a Fanvue outage. Never reuse stale audience lists.
        const [paidLibrary, freeLibrary] = await Promise.all([
          api<Data>("/library"), api<Data>("/library?mode=free")
        ]);
        if (paidLibrary.account!==freeLibrary.account || paidLibrary.folder===freeLibrary.folder) throw error;
        return {
          ...paidLibrary, freeMedia:freeLibrary.media, lists:[],
          blocked:"Draft only. Refresh to reconnect to Fanvue before sending.",
          warning:error instanceof Error ? error.message : "Audience unavailable."
        };
      });
      result.lists = result.lists.filter(list =>
        !(list.id.startsWith("smart:") && list.name.trim().toLowerCase() === "followers")
      );
      if (data && data.account!==result.account) clear();
      const available = free ? result.freeMedia ?? [] : result.media;
      if (initialSelection.current.length) {
        setSelected(available.filter(i=>initialSelection.current.includes(i.id)).map(i=>i.id));
        initialSelection.current=[];
      } else {
        setSelected(old=>old.filter(id=>available.some(i=>i.id===id)));
        setPreview(old=>old && available.some(i=>i.id===(old.source ?? old.id)) ? old : undefined);
      }
      setInclude(old=>old.filter(id=>result.lists.some(list=>list.id===id)));
      setData(result); setHistory(undefined); setTab("Create");
    });
  }
  useEffect(()=>{ load(); },[]); // Initial account snapshot. Refresh is explicit.
  function report(next:string) {
    setTab(next);
    if (next!=="Create" && data) void run("Reading Fanvue reports",async()=>{
      setHistory(undefined); setHistory(await api<History>("/history?account="+data.account));
    });
  }
  const ready = !tooMany && !editing && (!audienceKey || !!recipients?.length) && valid && !!data && !data.blocked && include.length>0
    && !!text.trim() && (free ? !!data.freeMedia : selected.length>0 && cents>=300);
  async function send() {
    if (!ready || !data || busy || submitting.current || (later && !validTime(scheduled,Date.now()))) return;
    submitting.current=true;
    try {
      await run(later ? "Scheduling broadcast" : "Sending broadcast", async()=>{
        // Bind submission to the server-validated audience and media snapshot.
        const check=await api<Review>("/review", {
          account:data.account, name:Array.from(text.trim().replace(/\s+/g, " ")).slice(0, 65).join(""), text:text.trim(),
          ...(free ? {mode:"free",freeMedia:selected} : {mode:"paid",price:cents,paid:selected,teaser:teaser||null}),
          expectedFans:include.some(id=>id.startsWith("rule:")) ? recipients?.map(f=>f.uuid) : undefined,
          include, exclude:[], skip:once.map(f=>f.uuid), expectedAlways:always.map(f=>f.uuid),
          scheduled:later ? new Date(scheduled).toISOString() : null,
        });
        if (check.blocked || !check.token || !(check.count>0))
          throw new Error(check.blocked || "No eligible recipients. Check your lists.");
        if (recipients && check.count!==recipients.length)
          throw new Error("Audience size changed. Refresh before sending.");
        const receipt=await api<Receipt>("/confirm/"+check.token+"?account="+data.account+"&approval="+verb,{});
        setNotice("Fanvue · "+(receipt.status || "Submitted")+" · "+receipt.uuid);
        clear();
      });
    } finally { submitting.current=false; }
  }
  function closeListDialog() {
    listDialog.current?.close();
    setDeleting(undefined);
  }
  async function deleteList() {
    if (!data || !deleting?.id.startsWith("custom:") || busy || submitting.current) return;
    submitting.current=true;
    try {
      await run("Deleting custom list", async()=>{
        const id=deleting.id;
        await api("/custom-lists/"+encodeURIComponent(id.slice(7))+"/delete", {
          account:data.account, name:deleting.name,
        });
        setData(old=>old && {...old,lists:old.lists.filter(l=>l.id!==id)});
        setInclude(old=>old.filter(key=>key!==id));
        setNotice("Deleted custom list “"+deleting.name+"” from Fanvue.");
      });
    } finally {
      submitting.current=false;
      closeListDialog();
    }
  }
  function dismissCancellation() {
    cancelDialog.current?.close(); setCancelling(undefined); setApproval("");
  }
  async function cancel() {
    if (!data || !cancelling?.scheduledAt || approval!=="CANCEL" || submitting.current) return;
    submitting.current=true;
    await run("Cancelling broadcast",async()=>{
      try {
        await api("/cancel/"+cancelling.uuid,{account:data.account,scheduledAt:cancelling.scheduledAt,approval});
        setHistory(old=>old && {...old,items:old.items.filter(r=>r.uuid!==cancelling.uuid)});
        setNotice("Scheduled broadcast canceled.");
      } finally { dismissCancellation(); }
    });
    submitting.current=false;
  }
  function fanName(fan:Fan) {
    return <span>{fan.displayName || fan.handle || fan.uuid} {fan.handle && <small>@{fan.handle.replace(/^@/,"")}</small>}</span>;
  }
  function exclusions(rows:Fan[], permanent:boolean) {
    if (!rows.length) return null;
    return <>
      <h3 className="mp-custom-heading">{permanent?"Always exclude":"This broadcast only"}</h3>
      {rows.map(fan=><div className="mp-list" key={fan.uuid}>
        {fanName(fan)}
        <button type="button" aria-label={"Remove exclusion for "+fan.displayName}
          onClick={()=>permanent ? void changeAlways(fan,false) : setOnce(old=>old.filter(f=>f.uuid!==fan.uuid))}>Remove</button>
      </div>)}
    </>;
  }
  function isCustom(l:List) { return l.id.startsWith("custom:") || !!l.rules; }
  const customLists = data?.lists.filter(isCustom) ?? [];
  function updateList(row:List) {
    setData(old=>old && {...old,lists:old.lists.some(l=>l.id===row.id)?
      old.lists.map(l=>l.id===row.id?row:l):[...old.lists,row]});
    setBuilding(undefined);
    if (include.includes(row.id)) setInclude(old=>[...old]);
  }
  function manageRule(row:List,action:"delete"|"refresh") {
    if (!data) return;
    void run(action==="delete"?"Removing dynamic list":"Refreshing audience",async()=>{
      const updated=await api<List>("/builder/"+action,{account:data.account,key:row.id});
      if (action==="refresh") updateList(updated);
      else {
        setInclude(old=>old.filter(id=>id!==row.id));
        setData(old=>old&&{...old,lists:old.lists.filter(l=>l.id!==row.id)});
        closeListDialog();
      }
    });
  }
  async function viewMembers(list:List) {
    if (!data) return;
    const requestId=++memberRequest.current;
    setViewing(list); setMemberRows(undefined); setMemberError(""); setMemberSearch("");
    if (!memberDialog.current?.open) memberDialog.current?.showModal();
    try {
      const rows=await api<Fan[]>("/recipients",{account:data.account,include:[list.id]});
      if (requestId!==memberRequest.current) return;
      setMemberRows(rows);
      setData(old=>old && old.account===data.account ? {...old,lists:old.lists.map(l=>
        l.id===list.id?{...l,count:rows.length}:l)} : old);
    } catch {
      if (requestId===memberRequest.current) setMemberError("Could not load members from Fanvue.");
    }
  }
  const memberQuery=memberSearch.trim().replace(/^@/,"").toLowerCase();
  const visibleMembers=memberRows?.filter(f=>!memberQuery ||
    [f.displayName,f.handle].some(value=>value.toLowerCase().includes(memberQuery)));
  function audienceRow(l: List) {
    const dated=l.id.startsWith("custom:") && !l.rules
      ? /^(\d{4}-\d{2}-\d{2}) - (.+)$/.exec(l.name) : null;
    const displayName=dated?.[2] ?? l.name;
    const subtitle=l.rules ? describe(l.rules) : dated ? "Created on "+dated[1] : undefined;
    return <div className="mp-list mp-audience-row" key={l.id}>
        <label className="mp-audience-option">
          <input type="checkbox" aria-label={l.name} checked={include.includes(l.id)}
            onChange={()=>setInclude(old=>toggle(old,l.id))}/>
          {isCustom(l) ? <>
            <span className="mp-list-name" title={l.name}>{displayName}</span>
            <strong className={"mp-list-type "+(l.rules?"mp-dynamic":"mp-static")}>
              {l.rules?"Dynamic":"Static"}
            </strong>
          </> : <span>{l.name} <small>· {l.id.split(":")[0]}</small></span>}
        </label>
          <button type="button" className="mp-member-count" aria-haspopup="dialog"
            aria-label={"View members of "+l.name} onClick={()=>void viewMembers(l)}>
            {l.count==null?"View members":l.count+(l.count===1?" member":" members")}
          </button>
          {isCustom(l) && <ListActions list={l}
            refresh={()=>manageRule(l,"refresh")}
            edit={()=>setBuilding({editing:l})}
            remove={()=>{setDeleting(l);listDialog.current?.showModal();}}/>}
          {subtitle && <small className="mp-list-criteria" title={subtitle}>{subtitle}</small>}
        </div>;
  }

  return <section className="mp">
    <PageHeader title="Broadcast Studio" description="Send or schedule a paid PPV or a free message on Fanvue." />
    <div className="mp-toolbar">
      {data && tab==="Create" && <div className="mp-mode" role="group" aria-label="Broadcast type">
        {[false,true].map(isFree=><button key={String(isFree)} disabled={!!busy}
          aria-pressed={isFree===free} onClick={()=>{
            if (isFree===free) return;
            setFree(isFree); setSelected([]); resetPreview(); setPrice(""); setError(""); setNotice("");
          }}>{isFree?<><MessageCircle size={16}/>Free Message</>:<><RadioTower size={16}/>Paid PPV</>}</button>)}
      </div>}
      <nav aria-label="Broadcast Studio views">
        {["Create","Scheduled","History","Analytics"].map(t=>
          <button key={t} disabled={!!busy||!data} aria-pressed={tab===t} onClick={()=>report(t)}>{t}</button>)}
        <button aria-label="Refresh" title="Refresh" disabled={!!busy} onClick={()=>tab==="Create"?load():report(tab)}>
          <RefreshCw size={16}/>
        </button>
      </nav>
    </div>
    {busy && <p role="status">{busy}…</p>}{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {data && tab!=="Create" && history && <Reports data={data} history={history} tab={tab} onCancel={row=>{
      setApproval(""); setCancelling(row); cancelDialog.current?.showModal();
    }} />}
    {building && data && <AudienceBuilder account={data.account} editing={building.editing} request={api}
      close={()=>setBuilding(undefined)} saved={updateList}/>}
    <dialog ref={memberDialog} className="mp-members" aria-labelledby="member-list-title"
      onClose={()=>{memberRequest.current++; setViewing(undefined); setMemberRows(undefined);}}>
      <div className="mp-row">
        <h2 id="member-list-title">{viewing?.name}</h2>
        <button type="button" aria-label="Close members" onClick={()=>memberDialog.current?.close()}><X size={16}/></button>
      </div>
      {memberError && viewing ? <>
        <p role="alert">{memberError}</p>
        <button type="button" onClick={()=>void viewMembers(viewing)}>Retry</button>
      </> : !memberRows ? <p role="status">Loading members...</p> :
        !memberRows.length ? <p>No members in this list.</p> : <>
          <input type="search" placeholder="Search by name or @handle" aria-label="Search list members"
            value={memberSearch} onChange={e=>setMemberSearch(e.target.value)}/>
          <small aria-live="polite">{visibleMembers?.length} of {memberRows.length} {memberRows.length===1?"member":"members"}</small>
          {visibleMembers?.length ? <ul>{visibleMembers.map(fan=>
            <li className="mp-list" key={fan.uuid}>{fanName(fan)}</li>)}</ul> : <p>No matching members.</p>}
        </>}
    </dialog>
    <dialog ref={listDialog} aria-labelledby="delete-list-title" onCancel={e=>{e.preventDefault(); if(!busy) closeListDialog();}}>
      <h2 id="delete-list-title">Delete custom list?</h2>
      {deleting && <>
        {deleting.rules ? <p>Remove “{deleting.name}” from Creator-OS? Scheduled broadcasts keep their audience.</p> :
          <p>Delete “{deleting.name}” from Fanvue? This removes the list and its memberships. Fans keep their subscriptions.</p>}
        <div className="mp-row">
          <button type="button" disabled={!!busy} onClick={closeListDialog}>Cancel</button>
          <button type="button" className="mp-delete" disabled={!!busy} onClick={()=>deleting.rules?manageRule(deleting,"delete"):void deleteList()}>{busy?"Deleting…":"Delete list"}</button>
        </div>
      </>}
    </dialog>
    <dialog ref={cancelDialog} aria-label="Cancel scheduled broadcast" onCancel={e=>{if(busy)e.preventDefault();else dismissCancellation();}}>
      {cancelling?.scheduledAt && <>
        <h2>Cancel this scheduled broadcast?</h2>
        <p>{cancelling.name} · {cancelling.price ? money(cancelling.price) : "Free Message"} · {displayTime(cancelling.scheduledAt)}</p>
        <p>{cancelling.text}</p>
        <small>Campaign ID · {cancelling.uuid}</small>
        <label>Type CANCEL to stop delivery<input disabled={!!busy} value={approval} onChange={e=>setApproval(e.target.value)}/></label>
        <div className="mp-row"><button disabled={!!busy} onClick={dismissCancellation}>Keep scheduled</button>
          <button disabled={!!busy||approval!=="CANCEL"||Date.parse(cancelling.scheduledAt)-now<=60000} onClick={()=>void cancel()}>Confirm cancellation</button></div>
      </>}
    </dialog>
    {data && tab==="Create" && <>
      {free && !data.freeMedia && <p role="alert">Refresh after the Broadcast Studio server updates.</p>}
      {data.blocked && <p className="mp-warning">{data.blocked}</p>}
      {!free && picker && <PaidMediaPicker account={data.account} items={picker}
        limit={2000-selected.length-Number(!!teaser)} onCancel={()=>setPicker(undefined)}
        onAdd={items=>{
          const known=new Set(media.map(item=>item.id));
          setData({...data,media:[...media,...items.filter(item=>!known.has(item.id))]});
          setSelected([...selected,...items.map(item=>item.id)]);
          setPicker(undefined);
        }}/>}
      <fieldset disabled={!!busy} className="mp-layout"><div>
      <div className="mp-card">
        <div className="mp-row"><h2>{free?"Optional media":"Campaign media"}</h2>
          <Link className="mp-link" to={free?"/library/free-engagement":"/library/mass-ppv"}>
            {free?"Free Engagement Library":"Mass PPV Library"} →</Link>
        </div>
        {free ? <small>Send text alone or attach free images and videos. Everyone you select can open them.</small> : <>
          {!media.length && <p>Add images or videos to start your bundle.</p>}
          {media.length>0 && <small>Check the files to sell together for one price. Click an image to blur a teaser.</small>}
        </>}
        {!free && <div className="mp-bundle">
          <span aria-live="polite">{selected.length} paid {selected.length===1?"file":"files"}{teaser?" · 1 teaser":""}</span>
          {paidOptions.length>1 && <button type="button" onClick={()=>setSelected(allPaid?[]:paidOptions.map(item=>item.id))}>
            {allPaid?"Clear selection":`Select all (${paidOptions.length})`}
          </button>}
          <button type="button" onClick={openPaidLibrary}><Plus size={16}/>Add paid media</button>
        </div>}
        {tooMany && <small role="alert">Choose up to 2,000 files including the teaser.</small>}
        {!free && teaser && !selected.length && <small>Check at least one paid file to send this teaser.</small>}
        <div className="mp-grid mp-campaign-grid">
          {teaserTile}
          {displayedMedia.map(item=>{
          const paidImage = !free && !item.video;
          const checked = selected.includes(item.id);
          function toggleFile() {
            setSelected(toggle(selected,item.id));
          }
          return <div key={item.id} className={paidImage?"mp-product":undefined}>
            {paidImage ? <>
              <button className="mp-product-image" data-selected={checked}
                title={preview?.source===item.id?"Edit teaser":"Create teaser"}
                aria-label={(preview?.source===item.id?"Edit teaser for ":"Create teaser for ")+item.id}
                onClick={()=>setEditing(item.id)}>
                <Tile item={item} account={data.account}/>
              </button>
              <label title="Include as paid content">
                <input type="checkbox" checked={checked} aria-label={"Paid "+item.id} onChange={toggleFile}/>
              </label>
            </> : <button aria-pressed={checked} aria-label={(free?"Attach ":"Paid ")+item.id} onClick={toggleFile}>
              <Tile free={free} item={item} account={data.account}/>{checked&&<Check/>}</button>}
          </div>;
        })}</div>
        {!free && selected.length>0 && !preview && media.some(i=>!i.video && !selected.includes(i.id)) &&
          <details className="mp-custom-preview">
            <summary>Choose a separate teaser</summary>
            <small>Everyone will see the entire image you choose here.</small>
            <div className="mp-grid">{media.filter(i=>!i.video && !selected.includes(i.id)).map(item=>
              <button key={item.id} aria-label={"Use as teaser "+item.id} onClick={()=>setPreview({id:item.id})}>
                <Tile item={item} account={data.account}/>
              </button>)}</div>
          </details>}
        {!free && editing && createPortal(
          <BundleTeaserEditor broadcast deliverableId="" sourceAssetId={1}
            state={{sourceAssetId:1, blurStrength:priorMask?.blurStrength ?? 24, maskUrl:priorMask?.maskData ?? null,
              candidates:[{assetId:1,shotOrder:1,imageUrl:src(data.account,editing,false)}]}}
            onClose={()=>setEditing("")} onSaved={()=>{}}
            saveRequest={async mask=>{
              const result=await api<{id:string}>("/teaser",{account:data.account,source:editing,
                maskData:mask.maskData,blurStrength:mask.blurStrength});
              setPreview({id:result.id,source:editing,mask});
            }}/>, document.body)}
      </div>
      <div className="mp-card"><h2>Audience</h2><small>Check the lists you want to send to. Each recipient gets one message.</small>
        {data.lists.filter(l=>!isCustom(l)).map(audienceRow)}
        {(data.always || customLists.length>0) && <div className="mp-row">
          <h3 className="mp-custom-heading">Custom Lists</h3>
          {data.always && <button type="button" onClick={()=>setBuilding({})}><Plus size={15}/>Create Custom List</button>}
        </div>}
        {customLists.map(audienceRow)}
        <small>{data.warning}</small></div>
      {data.always && <section className="mp-card mp-exclusions">
        <h2>Exclude individual fans</h2>
        <small>Search the lists you checked. Always exclude applies to future Creator-OS broadcasts on this account. Scheduled broadcasts keep their original exclusions.</small>
        <input type="search" aria-label="Search fans" placeholder="Search by name or @handle"
          disabled={!fans} value={search} onChange={e=>setSearch(e.target.value)}/>
        {!include.length ? <small>Select an audience to search.</small> :
          people?.key===audienceKey && people.error ? <p role="alert">{people.error} Refresh to retry.</p> :
          !fans ? <small role="status">Counting recipients…</small> :
          <small aria-live="polite">{fans.length} unique · {fans.length-(recipients?.length??0)} excluded · {recipients?.length} recipients</small>}
        {query && matches && <>
          {!matches.length && <p>No matching recipients.</p>}
          {matches.slice(0,12).map(fan=><div key={fan.uuid} className="mp-list">
            {fanName(fan)}
            <button type="button" onClick={()=>{setOnce(old=>[...old,fan]); setSearch("");}}>This broadcast only</button>
            <button type="button" onClick={()=>void changeAlways(fan,true)}>Always exclude</button>
          </div>)}
          {matches.length>12 && <small>Showing 12 matches. Type more to narrow the results.</small>}
        </>}
        {exclusions(once,false)}
        {exclusions(always,true)}
      </section>}</div>
      <form className="mp-card mp-compose" onSubmit={event=>event.preventDefault()}>
        <h2>{free?"Free Message":"Paid PPV"}</h2>
        <label>Message<textarea required rows={5} maxLength={5000} placeholder="Write your message…" value={text} onChange={e=>setText(e.target.value)}/></label>
        {!free && <label>Unlock price (USD)<input type="number" required min="3" step="0.01" placeholder="3.00 minimum" value={price} onChange={e=>setPrice(e.target.value)}/></label>}
        <Delivery later={later} setLater={setLater} value={scheduled} setValue={setScheduled} now={now} ready={ready && !busy} onSend={()=>void send()} />
        <p>{selected.length} {free?"free":"paid"} {selected.length===1?"file":"files"} · {include.length} {include.length===1?"list":"lists"} selected
          {fans && <> · {recipients?.length} recipients</>}</p>
        {later && <button type="button" className="mp-primary" disabled={!ready || !!busy}
          onClick={event=>{ if (event.currentTarget.form?.reportValidity()) void send(); }}>
          <Send size={16}/>{busy || "Schedule Broadcast"}
        </button>}
        {error && <p role="alert">{error}</p>}
      </form></fieldset>
    </>}
  </section>;
}
