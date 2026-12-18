import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FolderInput, FolderPlus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { PageHeader } from "../../shared/ui/PageHeader";
import "./vault.css";

type Media = { id: string; name: string; kind: string; date: string | null; status: string; url: string | null; thumb: string | null };
type Inventory = { account: number; folders: string[]; items: Media[] };
type Action = { mode: "preview" | "move" | "delete"; item: Media } | { mode: "create" };
const base = "/api/v1/fanvue-vault";
const size = 24;

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(base + path, { ...options, cache: "no-store",
    headers: { "X-Creator-Vault": "1", "Content-Type": "application/json" } });
  const data = await res.json().catch(() => null);
  if (!res.ok || (data === null && !options.method))
    throw new Error(typeof data?.detail === "string" ? data.detail : "Vault unavailable. Refresh and try again.");
  return data;
}

function Preview({ item, full = false }: { item: Media; full?: boolean }) {
  const [failed, setFailed] = useState(false);
  const error = () => setFailed(true);
  if (!failed) {
    if (full && item.url && item.kind === "video") return <video controls src={item.url} onError={error} />;
    if (full && item.url && item.kind === "audio") return <audio controls src={item.url} onError={error} />;
    if (full && item.url && item.kind === "document") return <a href={item.url} target="_blank" rel="noreferrer">Open document</a>;
    const src = (item.kind === "image" && item.url) || item.thumb;
    if (src) return <img decoding="async" loading={full ? "eager" : "lazy"} src={src} alt={item.name} referrerPolicy="no-referrer" onError={error} />;
  }
  return <span>{item.status !== "ready" ? item.status : failed ? "Preview expired · Refresh" : item.kind}</span>;
}

export function FanvueVault() {
  const [data, setData] = useState<Inventory>();
  const [folder, setFolder] = useState("");
  const [ids, setIds] = useState<Set<string>>();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [page, setPage] = useState(0);
  const [version, refresh] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<Action>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const modal = useRef<HTMLDialogElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const c = new AbortController();
    setData(undefined); setError(""); setIds(undefined);
    api<Inventory>("", { signal: c.signal }).then(result => {
      if (c.signal.aborted) return;
      setData(result);
      setFolder(old => result.folders.includes(old) ? old : "");
    }).catch(e => { if (!c.signal.aborted) setError(e.message); });
    return () => c.abort();
  }, [version]);

  useEffect(() => {
    if (!data || !folder) return;
    const c = new AbortController();
    api<string[]>("/folder?" + new URLSearchParams({ name: folder, account: String(data.account) }), { signal: c.signal })
      .then(list => { if (!c.signal.aborted) setIds(new Set(list)); })
      .catch(e => { if (!c.signal.aborted) setError(e.message); });
    return () => c.abort();
  }, [data, folder]);

  function open(next: Action) {
    setProblem(""); setNotice(""); setName(""); setAction(next);
    modal.current?.showModal();
  }
  function close() { modal.current?.close(); setAction(undefined); }
  async function save() {
    if (!action || !data || busy) return;
    setBusy(true); setProblem("");
    const account = data.account;
    try {
      if (action.mode === "create") {
        await api("/folders", { method: "POST", body: JSON.stringify({ account, name: name.trim() }) });
        setNotice("Folder created · " + name.trim());
      } else if (action.mode === "move") {
        await api("/items/" + action.item.id + "/move", { method: "POST",
          body: JSON.stringify({ account, source: folder || null, name }) });
        setNotice((folder ? "Moved to " : "Added to ") + name);
      } else if (action.mode === "delete") {
        const id = action.item.id;
        await api("/items/" + id + "?account=" + account + "&confirm=" + id, { method: "DELETE" });
        setNotice("Removed from Fanvue Vault.");
      }
      close(); refresh(v => v + 1);
    } catch (e) { setProblem(e instanceof Error ? e.message : "Refresh to check the vault."); }
    finally { setBusy(false); }
  }
  const items = (data?.items ?? []).filter(i => (!folder || ids?.has(i.id)) && (!kind || i.kind === kind)
    && (i.name + " " + i.id).toLowerCase().includes(query.trim().toLowerCase()));
  const current = Math.min(page, Math.max(0, Math.ceil(items.length / size) - 1));
  const start = current * size;
  const loading = !data || (folder && !ids);
  const transfer = folder ? "Move to folder" : "Add to folder";
  const changePage = (n: number) => { setPage(n); grid.current?.scrollIntoView({ block: "start" }); };
  const pager = <div className="fv-pager">
    <span>{items.length ? start + 1 : 0}–{Math.min(start + size, items.length)} of {items.length}</span>
    <button aria-label="Previous page" disabled={!current} onClick={() => changePage(current - 1)}><ChevronLeft /></button>
    <button aria-label="Next page" disabled={start + size >= items.length} onClick={() => changePage(current + 1)}><ChevronRight /></button>
  </div>;
  return <section className="fv-vault">
    <PageHeader title="Fanvue Vault" description="Manage media on your connected Fanvue account." />
    <div className="fv-bar">
      <label><Search /><input type="search" placeholder="Search by name or ID" aria-label="Search vault" value={query}
        onChange={e => { setQuery(e.target.value); setPage(0); }} /></label>
      <select aria-label="Folder" value={folder} onChange={e => { setIds(undefined); setError(""); setFolder(e.target.value); setPage(0); }}>
        <option value="">All media</option>{data?.folders.map(f => <option key={f}>{f}</option>)}
      </select>
      <select aria-label="Media type" value={kind} onChange={e => { setKind(e.target.value); setPage(0); }}>
        <option value="">All types</option>{["image","video","audio","document","media"].map(k => <option value={k} key={k}>{k === "media" ? "Other" : k[0]?.toUpperCase() + k.slice(1)}</option>)}
      </select>
      <button disabled={!data} onClick={() => open({ mode: "create" })}><FolderPlus />New folder</button>
      <button onClick={() => { setNotice(""); refresh(v => v + 1); }}><RefreshCw />Refresh</button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {error ? <p role="alert">{error}</p> : loading ? <p role="status">Loading Fanvue Vault…</p> :
      <div ref={grid} className="fv-results">
        {pager}
        {!items.length && <p>{query || kind ? "No matches. Try another search or type." : "No media here yet."}</p>}
        <div className="fv-grid">{items.slice(start, start + size).map(item =>
          <article key={item.id}>
            <button className="fv-tile" aria-label={"Preview " + item.name} onClick={() => open({ mode: "preview", item })}>
              <Preview item={item} /><small>{item.kind}</small>
            </button>
            <div className="fv-info"><div><strong title={item.name}>{item.name}</strong>
              <small>{item.date ? new Date(item.date).toLocaleDateString() : item.status}</small></div>
              <button title={transfer} aria-label={transfer} onClick={() => open({ mode: "move", item })}><FolderInput /></button>
              <button title="Delete from vault" aria-label="Delete from vault" onClick={() => open({ mode: "delete", item })}><Trash2 /></button>
            </div>
          </article>)}</div>
        {items.length > 12 && pager}
      </div>}
    <dialog ref={modal} onCancel={e => { if (busy) e.preventDefault(); else setAction(undefined); }} aria-labelledby="fv-title">
      {action && <>
        <div className="fv-heading"><h2 id="fv-title">{action.mode === "create" ? "New folder" : action.mode === "delete" ? "Delete from Fanvue Vault?" : action.mode === "move" ? transfer : action.item.name}</h2>
          <button disabled={busy} aria-label="Close" onClick={close}><X /></button></div>
        {action.mode !== "create" && <><div className={action.mode === "preview" ? "fv-full" : "fv-mini"}><Preview key={action.item.id} item={action.item} full={action.mode === "preview"} /></div>
          <p>{action.item.name} · {action.item.id}</p></>}
        {action.mode === "delete" && <p>This removes the item from your live vault and every folder. Sent, posted and purchased copies remain available.</p>}
        {action.mode === "create" && <input aria-label="Folder name" placeholder="Folder name" maxLength={255} value={name} onChange={e => setName(e.target.value)} />}
        {action.mode === "move" && <>
          <p>{folder ? "Remove from “" + folder + "” after adding to the destination." : "Other folder memberships stay intact. To move out of a folder, open it first."}</p>
          <select aria-label="Destination" value={name} onChange={e => setName(e.target.value)}><option value="">Choose destination</option>
            {data?.folders.filter(f => f !== folder).map(f => <option key={f}>{f}</option>)}</select>
          {!data?.folders.some(f => f !== folder) && <button onClick={() => open({ mode: "create" })}>New folder</button>}
        </>}
        {problem && <p role="alert">{problem}</p>}
        {action.mode !== "preview" && <footer><button disabled={busy} onClick={close}>Cancel</button>
          <button className={action.mode === "delete" ? "fv-danger" : "fv-primary"} disabled={busy || (action.mode !== "delete" && !name.trim())}
            onClick={save}>{busy ? "Saving…" : action.mode === "create" ? "Create folder" : action.mode === "delete" ? "Delete from Fanvue" : transfer}</button></footer>}
      </>}
    </dialog>
  </section>;
}
