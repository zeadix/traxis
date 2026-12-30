import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { clipPlayback, clipUrl, isCloudMedia } from "./cloudLinks";
import { getLocale, localWords, t } from "./i18n";
import { Button } from "./ui/Button";
import cloudSearchLabels from "./cloudSearchLabels.json";
import { CloudLayouts } from "./layout/CloudLayouts";
import cloudThumbnailLabels from "./cloudThumbnailLabels.json";

type Role = "reader" | "editor" | "admin";
interface Recording {
  id: string;
  name: string;
  tags: string[];
  bytes: number;
  createdAt: string;
  hasThumbnail?: boolean;
  url: string;
}
interface Listing {
  role: Role;
  recordings: Recording[];
  truncated: boolean;
  thumbnailBackfill?: {
    candidates: string[];
    states: Record<string, ThumbnailState>;
    batchSize: number;
  };
}
type ThumbnailState = "pending" | "retry" | "unavailable";

const MessageSearch = lazy(() => import("./CloudMessageSearch").then(module => ({ default: module.CloudMessageSearch })));

const endpoint = "/cloud/api/recordings";
const backfillPath = "/thumbnail-backfill";
const tagsOf = (text: string) => [...new Set(text.split(",").map(tag => tag.trim()).filter(Boolean))];
function playerUrl(recording: Recording) {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set("pkg", recording.url);
  return url.href;
}

export function CloudRecordingLibrary() {
  const [searching, setSearching] = useState<string>();
  const [search, setSearch] = useState("");
  const [tags, setTags] = useState("");
  const [editing, setEditing] = useState<Recording>();
  const [editingClip, setEditingClip] = useState<Recording>();
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [share, setShare] = useState("");
  const [listing, setListing] = useState<Listing>();
  const [listedQuery, setListedQuery] = useState("");
  const [status, setStatus] = useState<"cloud.error" | "cloud.saved" | "cloud.denied">();
  const [thumbnailNotice, setThumbnailNotice] = useState<"queued" | "busy" | "skipped">();
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | undefined>(undefined);
  const poll = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);

  const request = useCallback(async (path: string, init: RequestInit, refresh = false, bookmark = false, background = false) => {
    if (active.current) {
      if (background || active.current !== poll.current) return;
      active.current.abort();
    }
    const controller = new AbortController();
    active.current = controller;
    if (background) poll.current = controller;
    if (!background) {
      setBusy(true);
      setStatus(undefined);
      setThumbnailNotice(undefined);
    }
    const get = async (suffix: string, options: RequestInit = {}) => {
      const response = await fetch(endpoint + suffix, { ...options, credentials: "same-origin",
        mode: "same-origin", redirect: "error", cache: "no-store", signal: controller.signal });
      if (response.status === 403 || response.status === 401) throw new Error("denied");
      if (!response.ok) throw new Error("cloud");
      return response;
    };
    try {
      if (bookmark) {
        const data = await (await get(path, init)).json();
        const link = clipUrl(data?.id);
        if (!link || !clipPlayback(data)) throw new Error("invalid clip");
        if (!controller.signal.aborted) {
          setShare(link.href);
          setEditingClip(undefined);
          setStatus("cloud.saved");
        }
        return;
      }
      if (refresh) {
        const response = await get(path, init);
        if (path === backfillPath) {
          const result: { queued: number; busy: number } = await response.json();
          if (!controller.signal.aborted) setThumbnailNotice(result.queued ? "queued" : result.busy ? "busy" : "skipped");
        }
      }
      const result: Listing = await (await get("?q=" + encodeURIComponent(search.trim()))).json();
      if (!["reader", "editor", "admin"].includes(result.role) || !Array.isArray(result.recordings)) throw new Error("cloud");
      if (!controller.signal.aborted) {
        setListedQuery(search.trim());
        setListing({ role: result.role, truncated: result.truncated === true, thumbnailBackfill: result.thumbnailBackfill,
          recordings: result.recordings.filter(row =>
          isCloudMedia(row.url) && /^[a-zA-Z0-9-]+$/.test(row.id) && Array.isArray(row.tags)) });
        if (refresh && path !== backfillPath) {
          setStatus("cloud.saved");
          setEditing(undefined);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const denied = error instanceof Error && error.message === "denied";
        if (denied) setListing(undefined);
        setStatus(denied ? "cloud.denied" : "cloud.error");
      }
    } finally {
      if (active.current === controller) active.current = undefined;
      if (poll.current === controller) poll.current = undefined;
      if (!background && !controller.signal.aborted) setBusy(false);
    }
  }, [search]);
  useEffect(() => {
    if (busy || listedQuery !== search.trim() || !Object.values(listing?.thumbnailBackfill?.states ?? {}).includes("pending")) return;
    const timer = window.setTimeout(() => void request("", {}, false, false, true), 2000);
    return () => window.clearTimeout(timer);
  }, [busy, listedQuery, listing, request, search]);
  const searchLabels = localWords(getLocale() === "zh" ? cloudSearchLabels.zh : cloudSearchLabels.en);
  const thumbnailLabels = localWords(getLocale() === "zh" ? cloudThumbnailLabels.zh : cloudThumbnailLabels.en);
  const thumbnailBatch = listing?.thumbnailBackfill?.candidates.slice(0, listing.thumbnailBackfill.batchSize);
  const canEdit = listing?.role === "editor" || listing?.role === "admin";
  return <section aria-label={t("cloud.title")}>
    <form className="xv-lab-bar" onSubmit={e => { e.preventDefault(); void request("", {}); }}>
      <input className="xv-input" type="search" aria-label={t("cloud.search")} placeholder={t("cloud.search")}
        value={search} onChange={e => setSearch(e.target.value)} maxLength={160} />
      <Button size="sm" type="submit" disabled={busy}>{t("cloud.search")}</Button>
      <Button size="sm" aria-expanded={searching === "library"}
        onClick={() => setSearching(old => old === "library" ? undefined : "library")}>{searchLabels.library}</Button>
    </form>
    {searching === "library" && <Suspense fallback={<p role="status">{t("app.loading")}</p>}>
      <MessageSearch />
    </Suspense>}
    {canEdit && <div className="xv-lab-bar">
      <input className="xv-input" aria-label={t("cloud.tags")} placeholder={t("cloud.tags")} maxLength={320}
        disabled={busy} value={tags} onChange={e => setTags(e.target.value)} />
      <input ref={fileInput} type="file" accept=".mcap,.xvp" hidden onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        void request("", { method: "POST", body: file, headers: { "Content-Type": "application/octet-stream",
          "X-Traxis-Filename": encodeURIComponent(file.name),
          "X-Traxis-Tags": encodeURIComponent(JSON.stringify(tagsOf(tags))) } }, true);
      }} />
      {editing ? <>
        <Button size="sm" disabled={busy} onClick={() => void request("/" + editing.id,
          { method: "PATCH", body: JSON.stringify({ tags: tagsOf(tags) }), headers: { "Content-Type": "application/json" } }, true)}>
          {t("cloud.saveTags")}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => { setEditing(undefined); setTags(""); }}>{t("device.close")}</Button>
      </> : <Button size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>{t("cloud.upload")}</Button>}
    </div>}
    {listing?.truncated && <p>{t("cloud.more")}</p>}
    {editingClip && <form className="xv-lab-bar" onSubmit={e => {
      e.preventDefault();
      if (!start || !end || Number(start) >= Number(end)) return;
      void request("/" + editingClip.id + "/clips", { method: "POST", body: JSON.stringify({
        start: Number(start), end: Number(end),
      }), headers: { "Content-Type": "application/json" } }, false, true);
    }}>
      <label>{t("cloud.clipStart")} <input className="xv-input" value={start} type="number" required min="0" step="any"
        onChange={e => setStart(e.target.value)} /></label>
      <label>{t("cloud.clipEnd")} <input className="xv-input" value={end} type="number" required min="0" step="any"
        onChange={e => setEnd(e.target.value)} /></label>
      <Button size="sm" type="submit" disabled={busy || !start || !end || Number(start) >= Number(end)}>{t("cloud.clipCreate")}</Button>
      <Button size="sm" onClick={() => setEditingClip(undefined)}>{t("device.close")}</Button>
      <span>{t("cloud.clipHint")}</span>
    </form>}
    {share && <div className="xv-lab-bar">
      <a href={share} target="_blank" rel="noopener noreferrer">{t("cloud.clipOpen")}</a>
      <input className="xv-input" value={share} readOnly aria-label={t("cloud.clipOpen")} onFocus={e => e.target.select()} />
    </div>}
    {((thumbnailBatch?.length ?? 0) > 0 || thumbnailNotice) && <div className="xv-lab-bar">
      {thumbnailBatch && thumbnailBatch.length > 0 && <Button size="sm" disabled={busy || listedQuery !== search.trim()}
        onClick={() => void request(backfillPath, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: thumbnailBatch }) }, true)}>{thumbnailLabels.generate}</Button>}
      {thumbnailNotice && <span role="status">{thumbnailLabels[thumbnailNotice]}</span>}
    </div>}
    {listing?.recordings.map(recording => <div key={recording.id}><div className="xv-lab-bar">
      {recording.hasThumbnail && <img alt="" loading="lazy" width="96" height="60"
        src={endpoint + "/" + recording.id + "/thumbnail"} />}
      <a href={playerUrl(recording)} target="_blank" rel="noopener noreferrer">{recording.name}</a>
      {listing.thumbnailBackfill?.states[recording.id] && <span>
        {thumbnailLabels[listing.thumbnailBackfill.states[recording.id]]}
      </span>}
      <Button size="sm" aria-expanded={searching === recording.id}
        onClick={() => setSearching(old => old === recording.id ? undefined : recording.id)}>{searchLabels.title}</Button>
      <span>{(recording.bytes / 1024 ** 2).toFixed(1)} MiB</span>
      {recording.tags.length > 0 && <span>{recording.tags.join(" · ")}</span>}
      {canEdit && <Button size="sm" disabled={busy} onClick={() => { setEditing(recording); setTags(recording.tags.join(", ")); }}>
        {t("cloud.editTags")}
      </Button>}
      {canEdit && <Button size="sm" disabled={busy} onClick={() => {
        setEditingClip(recording);
        setStart("");
        setEnd("");
        setShare("");
      }}>{t("cloud.clipCreate")}</Button>}
      {canEdit && <label>{t("cloud.thumbnail")} <input className="xv-input" type="file" accept="image/png" disabled={busy}
        onChange={e => {
          const image = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (image) void request("/" + recording.id + "/thumbnail",
            { method: "POST", body: image, headers: { "Content-Type": "image/png" } }, true);
        }} /></label>}
      {listing.role === "admin" && <Button size="sm" disabled={busy} onClick={() => {
        if (window.confirm(t("cloud.removeConfirm", { name: recording.name })))
          void request("/" + recording.id, { method: "DELETE" }, true);
      }}>{t("cloud.remove")}</Button>}
    </div>{searching === recording.id && <Suspense fallback={<p role="status">{t("app.loading")}</p>}>
      <MessageSearch id={recording.id} url={recording.url} />
    </Suspense>}</div>)}
    <p role="status">{status ? t(status) : listing?.recordings.length === 0 ? t("cloud.empty") : ""}</p>
    <CloudLayouts />
  </section>;
}
