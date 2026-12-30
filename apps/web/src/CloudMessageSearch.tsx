import { useEffect, useRef, useState } from "react";
import { isCloudMedia } from "./cloudLinks";
import { getLocale, localWords, t } from "./i18n";
import { Button } from "./ui/Button";
import createLabels from "./cloudSearchLabels.json";

type Labels = typeof createLabels.en;
export function cloudSearchText(key: keyof Labels) {
  return localWords(getLocale() === "zh" ? createLabels.zh : createLabels.en)[key];
}

type Result = {
  topic: string;
  time: string;
  seconds: number | null;
  snippet: string;
  recording?: { id: string; name: string; url: string };
};
type Coverage = { recordings: number; indexed: number; partial: number };
type Report = {
  status: string;
  canIndex?: boolean;
  results?: Result[];
  partial?: boolean;
  omitted?: number;
  truncated?: boolean;
  coverage?: Coverage;
};

export function CloudMessageSearch({ id, url }: { id?: string; url?: string }) {
  const library = id === undefined;
  const [recordingFilter, setRecordingFilter] = useState("");
  const [term, setTerm] = useState("");
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  const endpoint = "/cloud/api/recordings" + (id ? "/" + id : "");
  useEffect(() => () => active.current?.abort(), []);

  async function request(rebuild = false) {
    const needle = term.trim();
    if ((!needle && !rebuild) || active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    try {
      const response = await fetch(endpoint + (rebuild ? "/messages" : "/message-search"), {
        credentials: "same-origin", mode: "same-origin", method: "POST",
        ...(!rebuild && { headers: { "Content-Type": "application/json" },
          body: JSON.stringify(library ? { q: needle, recordings: recordingFilter.trim() } : { q: needle }) }),
        redirect: "error", cache: "no-store", signal: request.signal,
      });
      if (response.status === 401 || response.status === 403) throw new Error("denied");
      if (!response.ok) throw new Error("server");
      const value = await response.json() as Report;
      if (!request.signal.aborted) setReport(rebuild ? { ...value, canIndex: report?.canIndex } : value);
    } catch (error) {
      if (!request.signal.aborted)
        setReport({ status: error instanceof Error && error.message === "denied" ? "denied" : "error" });
    } finally {
      if (active.current === request) active.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  const summary = report?.status === "ready" ? report.results?.length ? "" : cloudSearchText("empty")
    : report?.status === "denied" ? t("cloud.denied")
    : report?.status === "error" ? t("cloud.error")
    : report?.status && Object.hasOwn(createLabels.en, report.status) ? cloudSearchText(report.status as keyof Labels) : "";
  return <section aria-label={cloudSearchText(library ? "library" : "title")}>
    <form className="xv-lab-bar" onSubmit={e => { e.preventDefault(); void request(); }}>
      <input className="xv-input" type="search" maxLength={160} aria-label={cloudSearchText("body")}
        placeholder={cloudSearchText("body")} value={term} onChange={e => setTerm(e.target.value)} />
      {library && <input className="xv-input" type="search" maxLength={160}
        aria-label={cloudSearchText("recordingFilter")} placeholder={cloudSearchText("recordingFilter")}
        value={recordingFilter} onChange={e => setRecordingFilter(e.target.value)} />}
      <Button size="sm" type="submit" disabled={busy || !term.trim()}>{cloudSearchText("submit")}</Button>
      {report?.canIndex && ["missing", "retry", "busy", "quota"].includes(report.status) &&
        <Button size="sm" disabled={busy} onClick={() => void request(true)}>{cloudSearchText("index")}</Button>}
    </form>
    {summary && <p role="status">{summary}</p>}
    {report?.status === "ready" && <>
      {report.coverage && <p role="status" data-library-search-coverage="">
        {cloudSearchText("coverage").replace("{indexed}", String(report.coverage.indexed))
          .replace("{recordings}", String(report.coverage.recordings)).replace("{partial}", String(report.coverage.partial))}
      </p>}
      {report.partial && <p role="status">{cloudSearchText("partial")}</p>}
      {!!report.omitted && <p>{cloudSearchText("omitted")} {report.omitted}</p>}
      {report.truncated && <p>{cloudSearchText("truncated")}</p>}
      <ul>
        {report.results?.map((hit, i) => {
          const source = library ? hit.recording?.url : url;
          if (!isCloudMedia(source)) return null;
          const link = new URL(location.pathname, location.origin);
          link.searchParams.set("pkg", source);
          if (typeof hit.seconds === "number" && Number.isFinite(hit.seconds) && hit.seconds >= 0) {
            link.searchParams.set("t", String(hit.seconds));
          }
          return <li key={(hit.recording?.id ?? "") + "-" + hit.time + "-" + i}>
            <a href={link.href} target="_blank" rel="noopener noreferrer">
              {library && <><bdi>{hit.recording?.name}</bdi> · </>}
              <bdi>{hit.topic}</bdi> · {hit.seconds == null ? hit.time + " ns" : hit.seconds.toFixed(3) + " s"}
            </a>
            <p><bdi>{hit.snippet}</bdi></p>
          </li>;
        })}
      </ul>
    </>}
  </section>;
}
