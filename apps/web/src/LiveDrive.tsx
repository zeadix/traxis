import { useLayoutEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { Button } from "./ui/Button";
import { FoxgloveConnection } from "./ros/foxglove";
import type { LiveConnection } from "./ros/live";

type Link = LiveConnection | FoxgloveConnection;
const directions = [
  ["↑", "live.forward", 0.15, 0],
  ["↓", "live.reverse", -0.15, 0],
  ["↶", "live.left", 0, 0.3],
  ["↷", "live.right", 0, -0.3],
] as const;
const TYPE = "geometry_msgs/msg/Twist";

/** Explicit opt-in per connection/topic. The receiver must enforce its own watchdog. */
export function LiveDrive({ link, topic }: { link: Link; topic: string }) {
  const [armed, setArmed] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef<{ timer: number; zero: () => boolean } | null>(null);
  const send = (x: number, z: number) => {
    const msg = { linear: { x, y: 0, z: 0 }, angular: { x: 0, y: 0, z } };
    try {
      return link instanceof FoxgloveConnection
        ? link.publishMessage(topic, TYPE, msg)
        : link.publish(topic, TYPE, msg);
    } catch {
      return false;
    }
  };
  const stop = () => {
    const cmd = active.current;
    if (!cmd) return;
    active.current = null;
    clearInterval(cmd.timer);
    if (!cmd.zero()) {
      setFailed(true);
      setArmed(false);
    }
  };
  const disarm = () => {
    stop();
    setArmed(false);
  };
  const start = (x: number, z: number) => {
    if (!armed || active.current || document.hidden) return;
    const tick = () => {
      if (send(x, z)) return;
      disarm();
      setFailed(true);
    };
    active.current = { timer: window.setInterval(tick, 100), zero: () => send(0, 0) };
    tick();
  };
  useLayoutEffect(() => {
    setArmed(false);
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") disarm();
    };
    window.addEventListener("blur", disarm);
    window.addEventListener("pagehide", disarm);
    document.addEventListener("visibilitychange", disarm);
    window.addEventListener("keydown", escape);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      stop();
      window.removeEventListener("blur", disarm);
      window.removeEventListener("pagehide", disarm);
      document.removeEventListener("visibilitychange", disarm);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [link, topic]);
  return (
    <section className="xv-drive">
      <label>
        <input
          type="checkbox"
          checked={armed}
          onChange={(e) => {
            setFailed(false);
            if (e.target.checked) setArmed(true);
            else disarm();
          }}
        />
        {t("live.arm", { topic })}
      </label>
      {armed && (
        <>
          {directions.map(([icon, label, x, z]) => (
            <Button
              size="sm"
              key={label}
              aria-label={t(label)}
              title={t(label)}
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                start(x, z);
              }}
              onLostPointerCapture={stop}
              onBlur={stop}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  if (!e.repeat) start(x, z);
                }
              }}
              onKeyUp={(e) => {
                if (e.key === " " || e.key === "Enter") stop();
              }}
            >
              {icon}
            </Button>
          ))}
          <Button size="sm" onClick={disarm}>
            {t("live.halt")}
          </Button>
          <span>{t("live.watchdog")}</span>
        </>
      )}
      {failed && <span role="alert">{t("live.unavailable")}</span>}
    </section>
  );
}
