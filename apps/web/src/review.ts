import type { DataSource } from "./datasource";
import type { ChannelLike, PanelInstance } from "./panels/registry";
import type { ObjectLink } from "./scene/parse";
import type { Samples } from "./analysis";
import { csv } from "./analysis";
export type Channel = ChannelLike & { paths?: string[] };
export interface ReviewProps extends ObjectLink {
  sourceShift?: number;
  sourceLabel?: string;
  ds: DataSource | null;
  channels: Channel[];
  timeNs: number;
  t0: number;
  t1: number;
  win: PanelInstance;
  seek?: (ns: number) => void;
  set: (k: string, v: unknown) => void;
  mark: (ns: number, note: string, end?: number) => void;
  open: (type: "plot" | "gauge" | "signals" | "inspect" | "scene3d" | "image", channelId: number, path: string) => void;
}
export function download(name: string, body: Blob | string, mime = "text/plain") {
  const url = URL.createObjectURL(typeof body === "string" ? new Blob([body], { type: mime }) : body);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}
export function downloadCsv(name: string, rows: ReadonlyArray<readonly unknown[]>) {
  download(name + ".csv", "\uFEFF" + csv(rows), "text/csv;charset=utf-8");
}
// WASM resumes one window cursor per package. Serialize review panels for
// each underlying package, including replacement facades after page faults.
const queues = new WeakMap<object, Promise<unknown>>();
export async function series(ds: DataSource, id: number, t0: number, t1: number, path: string) {
  const key = ds.info ?? ds;
  const run = () => readSeries(ds, id, t0, t1, path);
  const prior = queues.get(key);
  const task = prior ? prior.then(run, run) : run();
  queues.set(key, task);
  try {
    return await task;
  } finally {
    if (queues.get(key) === task) queues.delete(key);
  }
}
async function readSeries(ds: DataSource, id: number, t0: number, t1: number, path: string) {
  if (ds.ensurePack && ds.pack_paths_for_channels) {
    const packs: string[] = JSON.parse(ds.pack_paths_for_channels(new Uint16Array([id])));
    await Promise.all(packs.map((p) => ds.ensurePack!(p)));
  }
  const args = [id, t0, t1, path, ""] as const;
  const result = ds.queryReady ? await ds.queryReady("numeric_series", [...args]) : ds.numeric_series(...args);
  return JSON.parse(String(result)) as Samples;
}
export function message(ds: DataSource, ch: Channel, ns: number): unknown {
  if (ch.encoding.toLowerCase() === "json") {
    const bytes =
      ds.raw_message_bytes?.(ch.id, ns) ??
      Uint8Array.from(atob(JSON.parse(ds.raw_message(ch.id, ns)).base64), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  if (ds.ros_decode_message) return JSON.parse(ds.ros_decode_message(ch.id, ns)).value;
}
export function htmlReport(title: string, labels: string[], rows: ReadonlyArray<readonly unknown[]>) {
  const esc = (s: unknown) =>
    String(s ?? "—")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  const content = rows.map((row) => "<tr>" + row.map((v) => "<td>" + esc(v) + "</td>").join("") + "</tr>").join("");
  download(
    "traxis-report.html",
    '<!doctype html><meta charset="utf-8"><title>' +
      esc(title) +
      "</title><style>body{font:14px system-ui;margin:4vw}table{border-collapse:collapse}td,th{padding:.5em 1em;border:1px solid lightgray;text-align:left}th{position:sticky;top:0;background:Canvas}</style><h2>" +
      esc(title) +
      "</h2><table><thead><tr>" +
      labels.map((x) => "<th>" + esc(x) + "</th>").join("") +
      "</tr></thead><tbody>" +
      content +
      "</tbody></table>",
    "text/html;charset=utf-8",
  );
}
