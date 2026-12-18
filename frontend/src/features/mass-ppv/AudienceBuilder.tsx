import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Lock, RefreshCw, Sparkles, X } from "lucide-react";

export type Rules = {
  group: "current"|"expired"|"both";
  activity: "any"|"inactive"|"previous"|"never"|"recent"|"ever";
  days: number;
  excludeTrials: boolean;
  spend: "any"|"none"|"over";
  dollars: number;
  ppvDays: number;
  joinedDays: number;
};
export type Audience = {id:string; name:string; count:number|null; rules?:Rules};
type Match = {neverChatted?:boolean; uuid:string; displayName:string; handle:string};
type Answer = {rules:Rules; name:string; requestedName:string|null; clarification:string};
type Turn = {role:"user"|"assistant"; text:string};
const assistant = (text:string):Turn => ({role:"assistant",text});

export function describe(r:Rules) {
  const group={current:"Current subscribers",expired:"Expired subscribers",both:"Current and expired subscribers"}[r.group];
  const activity={
    any:"", inactive:"no replies in the past "+r.days+" days, including those who never replied",
    previous:"chatted before but no replies in the past "+r.days+" days",
    never:"never replied",recent:"replied in the past "+r.days+" days",ever:"replied at least once"
  }[r.activity];
  return [group,
    r.joinedDays?"first subscribed in the past "+r.joinedDays+(r.joinedDays===1?" day":" days"):"",
    activity,r.excludeTrials?"excluding free trials":"",
    r.spend==="none"?"no lifetime spending":r.spend==="over"?"spent over $"+r.dollars:"",
    r.ppvDays?"purchased a paid message in the past "+r.ppvDays+" days":""
  ].filter(Boolean).join(" · ");
}

export function AudienceBuilder({account,editing,request,close,saved}:{
  account:number; editing?:Audience|undefined;
  request:<T>(path:string,body:unknown)=>Promise<T>;
  close:()=>void; saved:(row:Audience)=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const log=useRef<HTMLDivElement>(null);
  const [rules,setRules]=useState(editing?.rules);
  const [step,setStep]=useState<"chat"|"type"|"name">("chat");
  const [error,setError]=useState("");
  const titleInput=useRef<HTMLInputElement>(null);
  const [mode,setMode]=useState<"static"|"dynamic"|null>(editing?"dynamic":null);
  const [name,setName]=useState(editing?.name??"");
  const [askingNever,setAskingNever]=useState(false);
  const [prompt,setPrompt]=useState("");
  const [turns,setTurns]=useState<Turn[]>([assistant(editing?.rules?
    "You’re editing “"+editing.name+"”.\n"+describe(editing.rules)+"\nWhat would you like to change?":
    "Who would you like to reach? Describe your audience or ask how many fans match.")]);
  const [matches,setMatches]=useState<Match[]>();
  const [showMembers,setShowMembers]=useState(false);
  const [busy,setBusy]=useState("");
  const dynamic=mode==="dynamic";
  const draft=!!prompt.trim();
  const ready=matches!==undefined && !!mode && !!name.trim() && (dynamic || matches.length>0);
  function navigate(next:typeof step) {
    setError("");
    setStep(next);
  }
  useEffect(()=>{ dialog.current?.showModal(); input.current?.focus(); },[]);
  useEffect(()=>{
    if (log.current) log.current.scrollTop=log.current.scrollHeight;
    if (!busy && step==="chat") input.current?.focus();
    if (step==="name" && !busy) titleInput.current?.focus();
    if (step==="type") dialog.current?.querySelector<HTMLElement>(".mp-types button:enabled")?.focus();
  },[turns,busy,showMembers,step]);
  function say(text:string) {
    setTurns(old=>[...old,assistant(text)]);
  }
  async function ask() {
    const text=prompt.trim();
    if (!text || busy) return;
    setPrompt(""); setShowMembers(false);
    setTurns(old=>[...old,{role:"user",text}]);
    setBusy("Reading your request…");
    try {
      const reply=text.toLowerCase().replace(/[.!]+$/,"");
      const includeReply=askingNever && /^(yes|yeah|yep|no|nope)( please|, please)?$/.test(reply);
      // Preserve the exact filters for simple answers to the last question.
      const answer:Answer=rules && matches && includeReply
        ? {rules:reply.startsWith("no") ? {...rules,activity:"previous"} : rules,
           requestedName:null, name:reply.startsWith("no")?"Previously active - quiet "+rules.days+" days":name, clarification:""}
        : await request<Answer>("/builder/ask",{prompt:text,rules,history:turns.slice(-12)});
      if (answer.clarification) {
        setMatches(undefined); say(answer.clarification); return;
      }
      const reuse=includeReply && !reply.startsWith("no") && matches;
      setBusy("Checking Fanvue...");
      const fans=reuse || await request<Match[]>("/builder/preview",{account,rules:answer.rules});
      setRules(answer.rules);
      setName((answer.requestedName?.trim() || editing?.name || answer.name.trim() || describe(answer.rules)).slice(0,80));
      setMatches(fans);
      const never=fans.filter(f=>f.neverChatted).length;
      const count=fans.length+" matching "+(fans.length===1?"fan":"fans");
      setAskingNever(!!never && !reuse);
      const follow=never && !reuse ? never+" of them have never replied. Include them?" : "";
      say([count,describe(answer.rules),follow].filter(Boolean).join("\n"));
    } catch(e) {
      setMatches(undefined);
      say(e instanceof Error?e.message:"I couldn’t check that audience. Please try again.");
      setPrompt(text);
    } finally { setBusy(""); }
  }
  async function save() {
    if (step!=="name" || !matches || !ready || draft || busy || !rules) return;
    setError("");
    setBusy("Saving list…");
    try {
      const result=await request<Audience>("/builder/save",{
        account,rules,name:name.trim(),dynamic,key:editing?.id,expected:matches.map(f=>f.uuid)
      });
      saved(result);
    } catch(e) {
      setError(e instanceof Error?e.message:"Could not save the list. Check your lists before retrying.");
    } finally { setBusy(""); }
  }
  return <dialog className="mp-builder" aria-labelledby="builder-title" ref={dialog}
    onCancel={e=>{e.preventDefault(); if (!busy) close();}}>
    <div className="mp-row"><h2 id="builder-title"><Sparkles size={18}/> AI Audience Builder</h2>
      <button disabled={!!busy} aria-label="Close" onClick={close}><X size={16}/></button></div>
    {step==="chat" && <>
    <div className="mp-chat-log" ref={log} role="log" aria-label="Audience conversation">
      {turns.map((turn,i)=><p key={i} className={"mp-turn mp-turn-"+turn.role}>{turn.text}</p>)}
      {busy && <small role="status">{busy}</small>}
      {showMembers && matches && <ul aria-label="Matching fans">{matches.map(f=>
        <li key={f.uuid}>{f.displayName} <small>@{f.handle.replace(/^@/,"")}</small></li>)}</ul>}
    </div>
    <textarea ref={input} rows={2} disabled={!!busy} value={prompt} maxLength={1500}
      aria-label="Describe your audience" enterKeyHint="send"
      placeholder={rules?"Refine your audience...":"Try subscribers who haven't chatted in two weeks"}
      onChange={e=>setPrompt(e.target.value)}
      onKeyDown={e=>{
        if(e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault(); void ask();
        }
      }}/>
    <small>Enter to send · Shift + Enter for a new line</small>
    {matches && !busy && <div className="mp-row mp-chat-actions">
      <button aria-expanded={showMembers} disabled={draft} onClick={()=>setShowMembers(!showMembers)}>
        {showMembers?"Hide Members":"Preview Members"}</button>
      <button className="mp-primary" disabled={draft} onClick={()=>navigate(editing?"name":"type")}>
        {editing?"Continue":"Create My List"}</button>
    </div>}
    </>}
    {step!=="chat" && matches && rules && <div className="mp-list-step">
      <h3>{step==="type"?"Choose your list type":"Name your list"}</h3>
      <small>{describe(rules)}</small>
      {step==="type" ? <>
        <div className="mp-types">
          <button type="button" disabled={!matches.length} onClick={()=>{setMode("static"); navigate("name");}}>
            <Lock size={19}/><strong>Static List</strong>
            <small>{matches.length?"Keep the current members for a one-time campaign.":"A static list needs at least one member."}</small>
          </button>
          <button type="button" onClick={()=>{setMode("dynamic"); navigate("name");}}>
            <RefreshCw size={19}/><strong>Dynamic List</strong>
            <small>Refresh membership before each new broadcast. Scheduled audiences stay fixed.</small>
          </button>
        </div>
        <small>{matches.length} matching {matches.length===1?"fan":"fans"}</small>
      </> : <>
        <label>List name<input ref={titleInput} maxLength={80} value={name}
          disabled={!!busy} onChange={e=>{setName(e.target.value);setError("");}}/></label>
        <div><strong className={"mp-list-type "+(dynamic?"mp-dynamic":"mp-static")}>
          {dynamic?"Dynamic":"Static"}</strong> {matches.length} current {matches.length===1?"member":"members"}</div>
        {!dynamic && <small>Fanvue will show today's date before the name.</small>}
        {error && <p role="alert">{error}</p>}
      </>}
      <div className="mp-row">
        <button type="button" disabled={!!busy} onClick={()=>navigate(step==="type" || editing?"chat":"type")}>
          <ArrowLeft size={16}/>Back</button>
        {step==="name" && <button type="button" className="mp-primary" disabled={!ready || !!busy}
          onClick={()=>void save()}>{busy || (editing?"Save Changes":"Save List")}</button>}
      </div>
    </div>}
  </dialog>;
}
