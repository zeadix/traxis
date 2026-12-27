import { useEffect, useState } from "react";
import { t } from "./i18n";
import type { McapPosition, McapWindow } from "./remoteMcap";
import { Button } from "./ui/Button";

function byteLabel(n: number) {
  const rank = n < 1000 ? 0 : Math.min(4, Math.floor(Math.log10(n) / 3));
  return (n / (1000 ** rank)).toFixed(rank === 0 ? 0 : 2) + " " + ["B","kB","MB","GB","TB"][rank];
}

export function mcapReadLabel(bytes: number, fileSize: number) {
  return t("mcap.network", {read:byteLabel(bytes),size:byteLabel(fileSize)});
}

export function McapNavigation({ info, open, busy, cancel }: {
  info: McapWindow;
  open: (position: McapPosition) => void;
  busy: boolean;
  cancel: () => void;
}) {
  const [draft, setTarget] = useState<string | null>(null);
  // Do not erase an in-progress edit when playback advances in the background.
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setWaiting(true), 500);
    return () => { clearTimeout(timer); setWaiting(false); };
  }, [busy]);
  const navigate = (position: McapPosition) => {
    setTarget(null);
    open(position);
  };
  const target = draft ?? "";
  const jump = () => navigate({ seconds: Number(target) });
  return (
    <form
      className="xv-mcap-nav"
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        jump();
      }}
    >
      <strong>{info.xvp ? "XVP "+(info.first+1)+"/"+info.total : "MCAP"} · {t("desk.reader")}</strong>
      <Button
        size="sm"
        title={t("mcap.previous")}
        aria-label={t("mcap.previous")}
        disabled={!info.first}
        onClick={() => navigate({ index: info.first - 1, backward: true })}
      >
        ‹
      </Button>
      <Button
        size="sm"
        title={t("mcap.next")}
        aria-label={t("mcap.next")}
        disabled={info.next >= info.total}
        onClick={() => navigate({ index: info.next })}
      >
        ›
      </Button>
      <span className="xv-mcap-range">{t("mcap.range", { from: info.from.toFixed(2), to: info.to.toFixed(2) })}</span>
      <input
        className="xv-input"
        placeholder={t("mcap.position")}
        type="number"
        aria-label={t("mcap.jump")}
        title={t("mcap.jump")}
        name="time"
        min="0"
        max={info.duration}
        step="any"
        required
        value={target}
        onChange={(e) => setTarget(e.target.value)}
      />
      <Button size="sm" type="submit">
        {t("mcap.go")}
      </Button>
      {busy && waiting ? (
        <Button size="sm" type="button" onClick={cancel}>{t("settings.cancel")}</Button>
      ) : (
        <span className="xv-mcap-bytes">{!info.xvp && mcapReadLabel(info.received, info.sourceSize)}</span>
      )}
    </form>
  );
}
