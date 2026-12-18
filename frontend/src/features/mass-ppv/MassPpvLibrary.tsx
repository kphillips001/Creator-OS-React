import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Check, RadioTower, Undo2, Upload, X } from "lucide-react";
import { PageHeader } from "../../shared/ui/PageHeader";
import "./mass-ppv.css";
import "./library.css";

const base = "/api/v1/mass-ppv";
type Item = { id: string; video: boolean; origin?: string; locked: boolean; date: string };
type Inventory = { account: number; folder: string; media: Item[] };

async function request(path: string, method = "GET", body?: FormData) {
  const response = await fetch(base + path, { method, body, cache: "no-store", headers: { "X-PPV-Studio": "1" } });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.detail || "Could not load the broadcast library.");
  return result;
}

export function MassPpvLibrary({free=false}: {free?:boolean}) {
  const title = free ? "Free Engagement Library" : "Mass PPV Library";
  const mode = free ? "&mode=free" : "";
  const navigate = useNavigate();
  const [data, setData] = useState<Inventory>();
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<Item>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  async function refresh(action?: () => Promise<void>) {
    setBusy(true); setError("");
    try {
      try { await action?.(); }
      finally {
        const result: Inventory = await request(free ? "/library?mode=free" : "/library");
        setData(result);
        setSelected(old => old.filter(id => result.media.some(m => m.id === id)));
      }
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to refresh."); }
    finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);
  const url = (item: Item) => base + "/media/" + encodeURIComponent(item.id) + "?account=" + data?.account + mode;
  const visible = data?.media.filter(i => !filter || (i.video ? "video" : "image") === filter);
  return <section className="mp mpl">
    <PageHeader title={title} description={free ? "Images and videos for free messages. Select files to start a broadcast." : "Media reserved for paid broadcasts. Select files to start a campaign."} />
    <div className="mp-row">
      <select aria-label="Media type" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">All media</option><option value="image">Images</option><option value="video">Videos</option>
      </select>
      <label className="mp-upload"><Upload size={16}/>Add files
        <input disabled={busy || !data} type="file" multiple accept=".jpg,.jpeg,.png,.webp,.mp4,.webm,.mov"
          onChange={e => {
            const files = Array.from(e.target.files ?? []); e.target.value = "";
            void refresh(async () => {
              for (const file of files) {
                const form = new FormData(); form.set("file", file);
                await request("/upload?account=" + data?.account + mode, "POST", form);
              }
            });
          }}/>
      </label>
      <button disabled={busy} onClick={() => void refresh()}>Refresh</button>
      <button className="mp-primary" disabled={busy || !selected.length}
        onClick={() => navigate("/studio/mass-ppv", { state: { massPpvIds: selected, free } })}>
        <RadioTower size={16}/>Create broadcast ({selected.length})
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Updating library…</p>}
    {data && <small>{visible?.length} of {data.media.length} · {data.folder}</small>}
    {!busy && data && !data.media.length && <div className="mpl-empty">
      <RadioTower size={32}/><h2>No broadcast media yet</h2>
      <p>Use “Move to {title}” in Generation Library, or add files here.</p>
      <Link to="/library/generations" className="mp-link">Open Generation Library →</Link>
    </div>}
    <div className="mpl-grid">{visible?.map(item => <article key={item.id}>
      <button className="mpl-tile" aria-label={"Preview " + item.id} onClick={() => { setPreview(item); dialog.current?.showModal(); }}>
        {item.video ? <video preload="metadata" src={url(item)}/> : <img loading="lazy" src={url(item)} alt=""/>}
      </button>
      <small>{item.video ? "Video" : "Image"} · {new Date(item.date).toLocaleDateString()} · {item.locked ? "Uploaded" : "Local"}</small>
      <div className="mp-row">
        <button disabled={busy} aria-pressed={selected.includes(item.id)}
          onClick={() => setSelected(old => old.includes(item.id) ? old.filter(k => k !== item.id) : [...old, item.id])}>
          {selected.includes(item.id) ? <><Check size={16}/>Selected</> : "Select"}
        </button>
        {item.origin && !item.locked && <button disabled={busy} title="Return to Generation Library" aria-label="Return to Generation Library"
          onClick={() => void refresh(() => request("/return/" + encodeURIComponent(item.origin!) + "?account=" + data?.account + mode, "POST"))}><Undo2 size={16}/></button>}
      </div>
    </article>)}</div>
    <dialog ref={dialog} onClose={() => setPreview(undefined)}>
      <button aria-label="Close" onClick={() => dialog.current?.close()}><X size={16}/></button>
      {preview && (preview.video ? <video controls src={url(preview)}/> : <img src={url(preview)} alt={title+" preview"}/>)}
    </dialog>
  </section>;
}
