import { useMemo } from "react";
import { localWords, getLang, t } from "../i18n";
import type { LivePanelStatus } from "../LivePanel";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { toast } from "../ui/Toast";
import { displayAddress, type ProjectSource } from "./project";
import type { AppMenu } from "./useMenu";
import words from "./words.json";

interface Props {
  project?: ProjectSource;
  live: LivePanelStatus | null;
  stream: boolean;
  notice?: string;
  ordinal?: boolean;
  page?: AppMenu;
  show: (page?: AppMenu) => void;
}

export function ProjectBadge({project, live, stream, notice, ordinal, page, show}: Props) {
  const labels = localWords(words[getLang()]);
  const running = live && live.state !== "closed" ? live : undefined;
  const endpoint = useMemo(() => running?.url ? displayAddress(running.url) : "", [running?.url]);
  const protocol = running?.protocol === "foxglove" ? t("app.srcFoxglove")
    : running?.protocol === "rosbridge" ? t("app.srcRosbridge") : t("app.srcXvpStream");
  const state = running?.state === "open" ? t("app.connected")
    : running?.state === "connecting" ? t("ux.connecting")
    : running ? t("app.notConnected") : stream ? t("ux.disconnected") : "";
  const tone = running?.state === "connecting" ? "warn" : running?.state === "error" ? "danger"
    : running ? "ok" : !project || stream ? "idle" : "ok";
  const note = !running && !stream && notice;
  const prefix = note ? t(ordinal ? "local.sequence" : "local.partial") : state;
  const name = running || stream ? protocol : project?.name || t("app.noSource");
  const kind = running ? "address" : project?.kind;
  const path = running ? endpoint : project?.location;
  const location = kind === "sample" ? labels.sample + " · " + path
    : path || (kind === "directory" ? labels.localDirectory : kind === "file" ? labels.localFile : "");
  const locationLabel = running || stream ? labels.connection : kind === "address" ? labels.address : labels.location;
  const title = [prefix, name, location, note].filter(Boolean).join(" · ");
  const open = page === "project";
  const icon = kind === "address" ? "link" : kind === "sample" ? "layers" : "folder-open";
  const copy = async () => {
    if (!path) return;
    try {
      await navigator.clipboard.writeText(path);
      toast(t("lab.copied"), "ok");
    } catch {
      toast(labels.selectCopy, "info");
    }
  };
  return <>
    <div className="xv-project-slot">
      <button id="xv-project-button" type="button" className="xv-status" title={title}
        disabled={!project && !running} aria-label={labels.projectDetails + " · " + title}
        aria-expanded={open} aria-controls={open ? "xv-project-details" : undefined}
        onClick={() => show(open ? undefined : "project")}>
        <span className={"xv-status__dot xv-status__dot--" + tone} />
        <span className="xv-project-name">{prefix && <span>{prefix} · </span>}<bdi data-source-name>{name}</bdi></span>
        {location && <span className="xv-project-location">
          <Icon name={icon} size={13}/><bdi data-source-location dir="ltr">{path || location}</bdi>
        </span>}
        <Icon name="info" size={15} className="xv-project-compact"/>
      </button>
    </div>
    {open && <div id="xv-project-details" className="xv-source-pop" tabIndex={-1} role="group" aria-label={labels.projectDetails}>
      <strong>{labels.project}</strong>
      <div>{prefix && <span>{prefix} · </span>}<bdi>{name}</bdi></div>
      {location && <>
        <strong>{locationLabel}</strong>
        <div><bdi dir="ltr">{location}</bdi>
          {path && <Button size="sm" icon="copy" onClick={copy}>{labels.copy}</Button>}
        </div>
      </>}
      {note && <small>{note}</small>}
    </div>}
  </>;
}
