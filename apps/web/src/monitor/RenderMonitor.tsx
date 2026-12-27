import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { localWords, getLocale, subscribeLang, t } from "../i18n";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { createSampler, type Reading } from "./sample";
import { createTrace, downloadTrace } from "./trace";
import words from "./renderWords.json";
import "./monitor.css";

const labels: Record<string, string> = {
  webgpu: "WebGPU", webgl2: "WebGL2", "2d": "Canvas 2D", worker: "Worker", svg: "SVG", webcodecs: "WebCodecs",
};
const names = { video: "panel.video", image: "panel.image", scene3d: "panel.scene3d", wall: "panel.wall" } as const;
const icons = { video: "video", image: "image", scene3d: "cube", wall: "image" } as const;
const rate = (n?: number) => n === undefined ? "—" : n.toFixed(1);
const ms = (n?: number) => n === undefined ? "—" : n < 0.01 && n > 0 ? "<0.01" : n.toFixed(2);

function ReadingRow({ row, w }: { row: Reading; w: typeof words.en }) {
  const label = (raw?: string) => !raw ? "—" : raw === "pending" || raw === "native" ? w[raw] : labels[raw] ?? raw;
  const reason = row.fallback && (Object.hasOwn(w, row.fallback) ? w[row.fallback as keyof typeof w] : row.fallback);
  const name = [row.source, row.name || t(names[row.kind]), row.camera].filter(Boolean).join(" · ");
  return <tr data-monitor-panel={row.panel} data-monitor-camera={row.camera}>
    <th scope="row">
      <span title={[name, row.panel].filter(Boolean).join(" · ")}><Icon name={icons[row.kind]} size={13}/><b>{name}</b></span>
      {row.topic && <bdi dir="ltr" title={row.topic}>{row.topic}</bdi>}
    </th>
    <td data-label={w.renderer}>
      <strong>{row.backend === "native" ? w.img : label(row.backend)}</strong>
      {row.contentHz !== undefined && <small>{w.content} · {rate(row.contentHz)} Hz</small>}
      {row.software && <small>{w.software}</small>}
      {reason && <small className={row.fallback === "forced" || row.fallback === "small" ? undefined : "xv-rm-warn"}>{reason}</small>}
      {row.waiting && row.backend !== "pending" && <small>{w.pending}</small>}
      {!!row.overlays.length && <small>{w.overlay} · {row.overlays.map(label).join(" + ")}</small>}
    </td>
    <td data-label={w.decoder}>{label(row.decoder)}{row.codec && <small>{row.codec}</small>}</td>
    <td data-label={w.fps + " · FPS"}>{rate(row.fps)}</td>
    <td data-label={w.submit + " · ms"}>{ms(row.submitMs)}</td>
    <td data-label={w.gpu + " · ms"}>{ms(row.gpuMs)}</td>
  </tr>;
}

function move(el: HTMLElement, left: number, top: number) {
  el.style.left = Math.max(0, Math.min(left, window.innerWidth - el.offsetWidth)) + "px";
  el.style.top = Math.max(0, Math.min(top, window.innerHeight - el.offsetHeight)) + "px";
}

// Non-modal so the timeline and panel controls stay usable during playback.
export default memo(function RenderMonitor({ onClose }: { onClose: () => void }) {
  const w = localWords(words[useSyncExternalStore(subscribeLang, getLocale)==="zh"?"zh":"en"]);
  const [rows, setRows] = useState<Reading[]>([]);
  const [trace] = useState(createTrace);
  const box = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    // The command palette restores focus during its effect cleanup.
    box.current?.focus({ preventScroll: true });
    let timer: number | undefined;
    let frameId:number;
    function watch(now:number) {
      trace.frame(now);
      frameId=requestAnimationFrame(watch);
    }
    function stop() {
      cancelAnimationFrame(frameId);
      trace.pause();
      window.clearInterval(timer);
      delete root.dataset.renderMonitor;
    }
    function refresh() {
      stop();
      if (document.hidden) return;
      root.dataset.renderMonitor = "open";
      const sample = createSampler();
      function update() {
        const current=sample();
        trace.sample(current,performance.now());
        setRows(current);
      }
      update();
      frameId=requestAnimationFrame(watch);
      timer = window.setInterval(update, 1000);
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      stop();
    };
  }, [trace]);

  useLayoutEffect(() => {
    const el = box.current!;
    function clamp() {
      if (el.style.left) move(el, el.offsetLeft, el.offsetTop);
    }
    const resize = new ResizeObserver(clamp);
    resize.observe(el);
    window.addEventListener("resize", clamp);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", clamp);
      if (el.contains(document.activeElement)) {
        const buttons = document.querySelectorAll<HTMLButtonElement>("[data-shell-menu]");
        const trigger = [...buttons].find(b => b.dataset.shellMenu === t("shell.tools") && b.getClientRects().length);
        (trigger ?? document.querySelector<HTMLButtonElement>('[data-shell-menu="all"]'))?.focus();
      }
    };
  }, []);

  return createPortal(
    <section className="xv-render-monitor" aria-label={w.title} aria-description={w.move}
      ref={box} role="dialog" tabIndex={0} onKeyDown={e => {
        if (e.key === "Escape") onClose();
        else if (e.target === e.currentTarget && e.key.startsWith("Arrow")) {
          const el = e.currentTarget;
          move(el, el.offsetLeft + (e.key === "ArrowLeft" ? -24 : e.key === "ArrowRight" ? 24 : 0),
            el.offsetTop + (e.key === "ArrowUp" ? -24 : e.key === "ArrowDown" ? 24 : 0));
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}>
      <header title={w.move}
        onPointerDown={e => {
          if (e.button !== 0 || (e.target as Element).closest("button")) return;
          const el = box.current!;
          el.focus({ preventScroll: true });
          drag.current = { x: e.clientX - el.offsetLeft, y: e.clientY - el.offsetTop };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          if (drag.current) move(box.current!, e.clientX - drag.current.x, e.clientY - drag.current.y);
        }}
        onLostPointerCapture={() => { drag.current = null; }}>
        <Icon name="activity" size={16}/><strong>{w.title}</strong>
        <span>{w.interval}</span>
        <Button size="sm" variant="ghost" data-export-trace="" onClick={()=>downloadTrace(trace)}>{t("video.export")} JSON</Button>
        <Button variant="ghost" size="sm" icon="close" title={t("device.close")} aria-label={t("device.close")} onClick={onClose}/>
      </header>
      {!rows.length ? <p>{w.empty}</p> : <>
        <div className="xv-rm-scroll" tabIndex={0} role="region" aria-label={w.source}>
          <table>
            <thead><tr>
              <th>{w.source}</th><th>{w.renderer}</th><th>{w.decoder}</th>
              <th>{w.fps}<small>FPS</small></th>
              <th title={w.submitHint}>{w.submit}<small>ms</small></th>
              <th title={w.gpuHint}>{w.gpu}<small>ms</small></th>
            </tr></thead>
            <tbody>{rows.map((row, i) => <ReadingRow key={i} row={row} w={w}/>)}</tbody>
          </table>
        </div>
        <footer>{w.timing}{rows.some(row => row.decoder) && <div>{w.hardware}</div>}</footer>
      </>}
    </section>, document.body);
});
