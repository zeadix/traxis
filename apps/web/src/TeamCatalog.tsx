import { useState } from "react";
import { type Entry, shareable } from "./catalog";
import { readTeam, publishTeam, type TeamSnapshot } from "./teamIndex";
import { Button } from "./ui/Button";
import { t } from "./i18n";

export function TeamCatalog({ current, preview }: { current: Entry; preview: (entries?: Entry[]) => void }) {
  const [path, setPath] = useState("/team/recordings.json");
  const [snapshot, stage] = useState<TeamSnapshot>();
  const [status, show] = useState("");
  const [busy, lock] = useState(false);
  async function read() {
    lock(true);
    stage(undefined);
    preview();
    show("");
    try {
      const result = await readTeam(path);
      stage(result);
      preview(result.entries.length ? result.entries : undefined);
      if (!result.etag) show(t("lab.teamReadonly"));
    } catch {
      show(t("lab.teamError"));
    } finally {
      lock(false);
    }
  }
  async function publish() {
    if (!snapshot) return;
    lock(true);
    try {
      const ok = await publishTeam(snapshot, current);
      show(t(ok ? "lab.teamSaved" : "lab.teamConflict"));
    } catch {
      show(t("lab.teamError"));
    } finally {
      stage(undefined);
      preview();
      lock(false);
    }
  }
  return (
    <div className="xv-lab-bar" data-team-catalog="">
      <input
        className="xv-input"
        aria-label={t("lab.teamPath")}
        disabled={busy}
        value={path}
        onChange={(e) => {
          stage(undefined);
          show("");
          setPath(e.target.value);
        }}
      />
      <Button size="sm" disabled={busy} onClick={read}>
        {t("lab.teamRead")}
      </Button>
      {snapshot?.etag && shareable(current.url) && (
        <>
          <span>
            <bdi>{current.url}</bdi> · {current.tag} · {current.events?.length ?? 0}
          </span>
          <Button size="sm" disabled={busy} title={t("lab.teamHint")} onClick={publish}>
            {t("lab.teamPublish")}
          </Button>
        </>
      )}
      <span role="status">{status}</span>
    </div>
  );
}
