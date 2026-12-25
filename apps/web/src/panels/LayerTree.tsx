import { topicSearch } from "../ui/topicSearch";
import { useState } from "react";
import type { ChannelLike } from "./registry";
import { t } from "../i18n";
import { Button } from "../ui/Button";
export function LayerTree({
  channels,
  active,
  change,
}: {
  channels: ChannelLike[];
  active: number[];
  change: (ids: number[]) => void;
}) {
  const [query, filter] = useState("");
  const search = topicSearch(query);
  const groups = new Map<string, ChannelLike[]>();
  for (const c of channels) {
    if (!search.matches(c.topic) && !c.schemaName?.toLowerCase().includes(search.query)) continue;
    const prefix = c.topic.slice(0, c.topic.lastIndexOf("/")) || "/";
    const items = groups.get(prefix) ?? [];
    items.push(c);
    groups.set(prefix, items);
  }
  return (
    <div className="xv-layer-tree">
      <input
        className="xv-input"
        type="search"
        value={query}
        aria-label={t("lab.layerFilter")}
        placeholder={t("lab.layerFilter")}
        onChange={(e) => filter(e.target.value)}
      />
      {!groups.size && <div role="status">{t("topics.none")}</div>}
      {[...groups.entries()].map(([key, items]) => {
        const ids = items.map((c) => c.id),
          n = ids.filter((id) => active.includes(id)).length;
        const all = n === ids.length;
        return (
          <details open key={key}>
            <summary>
              {key} · {n}/{items.length}
              <Button
                size="sm"
                disabled={all && n === active.length}
                onClick={(e) => {
                  e.preventDefault();
                  change(all ? active.filter((id) => !ids.includes(id)) : [...new Set([...active, ...ids])]);
                }}
              >
                {all ? t("lab.hide") : t("lab.show")}
              </Button>
            </summary>
            {items.map((c) => (
              <div className="xv-settings-row" key={c.id}>
                <label title={c.topic + " · " + (c.schemaName ?? c.encoding)}>
                  <input
                    type="checkbox"
                    className="xv-settings-toggle"
                    checked={active.includes(c.id)}
                    disabled={active.length === 1 && active[0] === c.id}
                    onChange={(e) => change(e.target.checked ? [...active, c.id] : active.filter((id) => id !== c.id))}
                  />
                  <span>{c.topic.split("/").pop()}</span>
                </label>
                <Button size="sm" onClick={() => change([c.id])}>
                  {t("lab.only")}
                </Button>
              </div>
            ))}
          </details>
        );
      })}
    </div>
  );
}
