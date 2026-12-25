import { useState } from "react";
import { SHORTCUTS, shortcutGroups } from "./shortcuts";
import { STRINGS, t, type StringKey } from "./i18n";

function normalize(s: string) {
  return s.toLowerCase().replace(/[\s+]+/g, "");
}

export function ShortcutsWindow() {
  const [term, setTerm] = useState("");
  const query = normalize(term);
  const labels = (key?: StringKey) => key ? [t(key), STRINGS.zh[key], STRINGS.en[key]] : [];
  const results = SHORTCUTS.filter(s => !query || [
    s.keys, ...labels(s.keysKey), ...labels(s.action), ...labels(s.scope), ...labels(s.group),
  ].some(label => label && normalize(label).includes(query)));
  return (
    <div className="xv-shortcuts">
      <div className="xv-lib-search">
        <input className="xv-input" type="search" value={term} aria-label={t("menu.search")}
          placeholder={t("menu.search")} onChange={e => setTerm(e.target.value)} />
      </div>
      {shortcutGroups.map(group => {
        const rows = results.filter(s => s.group === group);
        return rows.length ? <section key={group}>
          <h3>{t(group)}</h3>
          <dl>{rows.map(s => (
            <div key={s.action}>
              <dt>{t(s.action)}{s.scope && <small>{t(s.scope)}</small>}</dt>
              <dd><kbd>{s.keysKey ? t(s.keysKey) : s.keys}</kbd></dd>
            </div>
          ))}</dl>
        </section> : null;
      })}
      <p role="status">{t(results.length ? "shortcuts.note" : "lab.empty")}</p>
    </div>
  );
}
