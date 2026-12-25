import { TopicSelect } from "./ui/TopicSelect";
import { useMemo, useState, useEffect, useRef } from "react";
import { diffFields, flatten, finite, previousStamp } from "./analysis";
import { type ReviewProps, downloadCsv, message, series } from "./review";
import { t } from "./i18n";
import { Button } from "./ui/Button";

function arrayFields(value: unknown, path = "", depth = 0): [string, unknown[]][] {
  if (Array.isArray(value)) return [[path, value]];
  if (!value || typeof value !== "object" || depth > 4) return [];
  return Object.entries(value)
    .slice(0, 128)
    .flatMap(([k, v]) => arrayFields(v, path ? path + "." + k : k, depth + 1));
}
function display(v: unknown) {
  return v === undefined ? "—" : v === null ? "null" : String(v);
}
function identity(item: unknown) {
  if (!item || typeof item !== "object") return;
  const obj = item as Record<string, unknown>,
    id = obj.id ?? obj.track_id ?? obj.object_id;
  if (typeof id === "string" || finite(id)) return String(id);
}
export function Inspector({
  ds,
  channels,
  timeNs,
  t0,
  t1,
  win,
  set,
  open,
  linkedObject,
  onLinkObject,
  seek,
}: ReviewProps) {
  const candidates = channels.filter((c) => !["video", "image", "pointcloud"].includes(c.kind ?? ""));
  const ch =
    candidates.find((c) => c.id === (win.settings?.channel ?? win.bindId)) ??
    candidates.find((c) => c.encoding === "json") ??
    candidates[0];
  const [pin, hold] = useState<{ time: number; value: unknown }>(),
    [filter, search] = useState(String(win.settings?.pa??"")),
    [field, choose] = useState(""),
    [sort, order] = useState({ key: "", dir: 1 }),
    [visible, columns] = useState(""),
    [offset, page] = useState(0),
    [error, fail] = useState<string | null>("");
  const mode = String(win.settings?.mode ?? "fields"),
    id = ch?.id;
  const current = ch ? (ds?.latest_log_time?.(id, timeNs) ?? timeNs) : timeNs;
  const snapshot = useMemo(() => {
    if (!ds || !ch) return {};
    try {
      return { value: message(ds, ch, current < 0 ? timeNs : current) };
    } catch (err) {
      return { error: String(err) };
    }
  }, [ds, ch, current, current < 0 ? timeNs : 0]);
  const job = useRef(0);
  useEffect(() => {
    hold(undefined);
    choose("");
    order({ key: "", dir: 1 });
    page(0);
    fail("");
    return () => {
      job.current++;
    };
  }, [id, ds?.baseUrl]);
  const arrays = useMemo(() => {
    if (mode !== "rows") return [];
    const value = snapshot.value as Record<string, unknown[]> | undefined;
    if (/JointState$/.test(ch?.schemaName ?? "") && value && Array.isArray(value.name)) {
      const joints = value.name.map((name, i) => ({
        name,
        position: value.position?.[i] ?? null,
        velocity: value.velocity?.[i] ?? null,
        effort: value.effort?.[i] ?? null,
      }));
      return [["JointState", joints]] as [string, unknown[]][];
    }
    return arrayFields(snapshot.value);
  }, [mode, snapshot.value, ch?.schemaName]);
  const [key, items] = arrays.find(([k]) => field === k) ?? arrays[0] ?? ["", []];
  const table = useMemo(() => {
    // Browsing a large array only needs one page of cells. Full-column
    // scans are explicit operations (search, sort, follow or CSV export).
    const paged =
      mode === "rows" && items.length > 80 && !filter && !sort.key && !(win.settings?.follow && linkedObject);
    const skip = paged ? Math.min(offset, Math.floor((items.length - 1) / 80) * 80) : 0;
    const maps = mode === "rows" ? (paged ? items.slice(skip, skip + 80) : items).map((v) => flatten(v, 500)) : [],
      keys = Array.from(new Set(maps.flatMap((m) => [...m.keys()])));
    const active = keys.filter(
      (k) => !visible || visible.split(",").some((s) => k.toLowerCase().includes(s.trim().toLowerCase())),
    );
    const rows = maps
      .map((map, i) => ({ i: skip + i, map, id: identity(items[skip + i]) }))
      .filter(
        ({ map, id }) =>
          (!win.settings?.follow || !linkedObject || (linkedObject.channel === ch?.id && id === linkedObject.id)) &&
          (!filter || [...map.values()].some((v) => display(v).toLowerCase().includes(filter.toLowerCase()))),
      );
    if (sort.key)
      rows.sort((a, b) => {
        const x = a.map.get(sort.key),
          y = b.map.get(sort.key);
        return (
          sort.dir *
          (finite(x) && finite(y) ? x - y : display(x).localeCompare(display(y), undefined, { numeric: true }))
        );
      });
    return { active, rows, paged };
  }, [mode, items, visible, filter, sort, linkedObject, win.settings?.follow, offset, ch?.id]);
  const fields = useMemo(
    () =>
      snapshot.value === undefined || mode === "rows"
        ? []
        : (mode === "diff"
            ? pin
              ? diffFields(pin.value, snapshot.value)
              : []
            : [...flatten(snapshot.value)].map(([k, v]) => [k, undefined, v] as const)
          ).filter(([k, a, b]) => [k, a, b].some((x) => display(x).toLowerCase().includes(filter.toLowerCase()))),
    [snapshot, pin, mode, filter],
  );
  const grid = mode === "rows";
  const count = grid ? (table.paged ? items.length : table.rows.length) : fields.length;
  const start = Math.min(offset, Math.max(0, Math.floor((count - 1) / 80) * 80));
  const titles = grid ? ["#", ...table.active] : mode === "diff" ? [t("lab.field"), "A", "B"] : [t("lab.field"), "B"];
  const controls = (path: string, value: unknown) =>
    finite(value) &&
    !path.includes("\\") && (
      <>
        {(win.type === "version" ? (["signals"] as const) : (["plot", "gauge", "signals"] as const)).map((type) => (
          <Button key={type} size="sm" onClick={() => open(type, id, path.replace(/\[(\d+)\]/g, ".$1"))}>
            {t(type === "plot" ? "panel.plot" : type === "gauge" ? "panel.gauge" : "panel.signals")}
          </Button>
        ))}
      </>
    );
  async function previous() {
    if (!ds || !ch) return;
    const seq = ++job.current;
    fail("");
    try {
      const stamp = await previousStamp(t0, Math.min(t1, current), async (lo, hi) =>
        seq === job.current ? (await series(ds, id, lo, hi, "__size")).times : undefined,
      );
      if (seq !== job.current) return;
      if (stamp === undefined) {
        fail(null);
        return;
      }
      const value = message(ds, ch, stamp);
      if (value === undefined) return fail(null);
      hold({ time: stamp, value });
      set("mode", "diff");
    } catch (err) {
      if (seq === job.current) fail(String(err));
    }
  }
  return (
    <section className="xv-lab">
      <div className="xv-lab-bar">
        <TopicSelect
          className="xv-select"
          value={id ?? ""}
          aria-label={t("raw.pickChannel")}
          onChange={(e) => set("channel", Number(e.target.value))}
        >
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.topic}
            </option>
          ))}
        </TopicSelect>
        {(["fields", "diff", "rows"] as const).map((m) => (
          <Button
            size="sm"
            key={m}
            active={mode === m}
            onClick={() => {
              page(0);
              set("mode", m);
            }}
          >
            {t(m === "fields" ? "lab.field" : m === "rows" ? "lab.rows" : "lab.diff")}
          </Button>
        ))}
        <Button
          size="sm"
          disabled={snapshot.value === undefined}
          onClick={() => {
            job.current++;
            hold({ time: current, value: snapshot.value });
            fail("");
            set("mode", "diff");
          }}
        >
          {t("lab.pin")}
        </Button>
        <Button size="sm" disabled={!ch} onClick={previous}>
          {t("lab.prev")}
        </Button>
        {pin && (
          <Button size="sm" onClick={() => seek?.(pin.time)}>
            A {((pin.time - t0) / 1e9).toFixed(3)} s
          </Button>
        )}
        <input
          className="xv-input"
          type="search"
          placeholder={t("lab.filter")}
          value={filter}
          onChange={(e) => {
            search(e.target.value);
            page(0);
          }}
        />
        {grid && (
          <>
            <select
              className="xv-select"
              disabled={!arrays.length} aria-label={t("lab.rows")}
              value={key}
              onChange={(e) => {
                choose(e.target.value);
                order({ key: "", dir: 1 });
                page(0);
              }}
            >
              {arrays.map(([k, list]) => (
                <option key={k} value={k}>
                  {k} [{list.length}]
                </option>
              ))}
            </select>
            <input
              className="xv-input"
              disabled={!arrays.length} placeholder={t("lab.columns")}
              value={visible}
              onChange={(e) => columns(e.target.value)}
            />
            <Button size="sm" active={!!win.settings?.follow} onClick={() => set("follow", !win.settings?.follow)}>
              {t("lab.follow")} {linkedObject?.id}
            </Button>
          </>
        )}
        <Button
          size="sm"
          disabled={!count}
          onClick={() => {
            if (table.paged) {
              const names = new Set<string>();
              for (const value of items) for (const key of flatten(value, 500).keys()) names.add(key);
              const cols = [...names].filter(
                (k) => !visible || visible.split(",").some((s) => k.toLowerCase().includes(s.trim().toLowerCase())),
              );
              downloadCsv("fields", [
                ["#", ...cols],
                ...items.map((value, i) => {
                  const row = flatten(value, 500);
                  return [i, ...cols.map((k) => row.get(k))];
                }),
              ]);
              return;
            }
            downloadCsv("fields", [
              titles,
              ...(grid
                ? table.rows.map((r) => [r.i, ...table.active.map((k) => r.map.get(k))])
                : fields.map(([k, a, b]) => (mode === "diff" ? [k, a, b] : [k, b]))),
            ]);
          }}
        >
          CSV
        </Button>
      </div>
      <div className="xv-lab-scroll">
        {snapshot.error ||
          (error ?? t("lab.tooFew")) ||
          (!ch || snapshot.value === undefined
            ? t("lab.tooFew")
            : mode === "diff" && !pin
              ? t("lab.pinHint")
              : !count
                ? t("lab.empty")
                : null)}
        <table>
          <thead>
            <tr>
              {titles.map((k, i) => (
                <th key={i}>
                  {grid && i ? (
                    <button onClick={() => order({ key: k, dir: sort.key === k ? -sort.dir : 1 })}>
                      {k}
                      {sort.key === k ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
                    </button>
                  ) : (
                    k
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid
              ? (table.paged ? table.rows : table.rows.slice(start, start + 80)).map((r) => (
                  <tr key={r.i} aria-selected={!!r.id && linkedObject?.channel === id && linkedObject.id === r.id}>
                    <td>
                      <Button
                        size="sm"
                        disabled={r.id === undefined}
                        onClick={() => onLinkObject?.({ channel: id, id: r.id! })}
                      >
                        {r.i}
                      </Button>
                    </td>
                    {table.active.map((k) => (
                      <td key={k}>{display(r.map.get(k))}</td>
                    ))}
                  </tr>
                ))
              : fields.slice(start, start + 80).map(([k, a, b]) => (
                  <tr key={k}>
                    <td>
                      <button title={t("lab.copy")} onClick={() => navigator.clipboard?.writeText(k)}>
                        {k}
                      </button>
                    </td>
                    {mode === "diff" && <td>{display(a)}</td>}
                    <td>{display(b)}</td>
                    <td>{controls(k, b)}</td>
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      <div className="xv-lab-bar">
        <Button size="sm" disabled={!start} onClick={() => page(start - 80)}>
          ‹
        </Button>
        {count ? start + 1 : 0}–{Math.min(count, start + 80)} / {count}
        <Button size="sm" disabled={start + 80 >= count} onClick={() => page(start + 80)}>
          ›
        </Button>
        {ch?.schemaName || ch?.encoding} · B {((current - t0) / 1e9).toFixed(3)} s
      </div>
    </section>
  );
}
