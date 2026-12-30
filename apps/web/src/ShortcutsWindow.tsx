import { useState, useSyncExternalStore } from "react";
import { getWorkspaceKeys, setWorkspaceKey, SHORTCUTS, shortcutGroups, subscribeWorkspaceKeys, workspaceCustomLabel, workspaceKeyLabel, workspaceKeyOptions } from "./shortcuts";
import { STRINGS, t, type StringKey } from "./i18n";

function normalize(s: string) {
  return s.toLowerCase().replace(/[\s+]+/g, "");
}

export function ShortcutsWindow() {
  const [term, setTerm] = useState("");
  const keys = useSyncExternalStore(subscribeWorkspaceKeys, getWorkspaceKeys);
  const shortcut = (action: StringKey) => action === "sc.palette" ? "palette" : action === "start.quick" ? "layouts" : undefined;
  const query = normalize(term);
  const labels = (key?: StringKey) => key ? [t(key), STRINGS.zh[key], STRINGS.en[key]] : [];
  const results = SHORTCUTS.filter(s => !query || [
    shortcut(s.action) ? workspaceKeyLabel(shortcut(s.action)!) : s.keys, ...labels(s.keysKey), ...labels(s.action), ...labels(s.scope), ...labels(s.group),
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
          <dl>{rows.map(s => {
            const id = shortcut(s.action);
            const other = id === "palette" ? "layouts" : "palette";
            return (
            <div key={s.action}>
              <dt>{t(s.action)}{s.scope && <small>{t(s.scope)}</small>}</dt>
              <dd>{id ? <><kbd>{workspaceKeyLabel(id)}</kbd> <select className="xv-select" aria-label={t(s.action)} value={keys[id]}
                onChange={e => {
                  const key = workspaceKeyOptions.find(value => value === e.target.value);
                  if (key !== undefined) setWorkspaceKey(id, key);
                }}>
                <option value="">{s.keys}</option>
                {workspaceKeyOptions.filter(Boolean).map(key => <option key={key} value={key} disabled={keys[other] === key}>
                  {workspaceCustomLabel(key)}
                </option>)}
              </select></> : <kbd>{s.keysKey ? t(s.keysKey) : s.keys}</kbd>}</dd>
            </div>
          ); })}</dl>
        </section> : null;
      })}
      <p role="status">{t(results.length ? "shortcuts.note" : "lab.empty")}</p>
    </div>
  );
}
