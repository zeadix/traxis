/**
 * 「扩展」视图（X1.9）：装扩展（文件 / 地址 / 注册表）、已安装清单（能力与贡献项）、启停 / 移除、
 * 被拒绝的调用与错误。
 *
 * 这里只做界面：安装、落盘、启动都在 manager.ts，界面靠 subscribeExt 跟着变。
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { t,getLocale } from "../i18n";
import { Button } from "../ui/Button";
import {PluginPreferences} from "./ShellExtensions";
import {blockedSources,blockSource,installFromRegistry,newer} from "./manager";
import { deniedOf } from "./host";
import {
  DEFAULT_REGISTRY_URL, BUNDLED_REGISTRY_URL, isOfficial,
  errorsOf,
  extVersion,
  fetchBytes,
  fetchRegistry,
  installExt,
  listInstalled,
  removeExt,
  setExtDisabled,
  subscribeExt,
  type ExtRegistry,
  type InstalledExt,
} from "./manager";

/** 扩展清单变了（安装 / 移除 / 启停 / 新的错误）就重画 */
function useInstalled(): InstalledExt[] {
  useSyncExternalStore(subscribeExt, extVersion, extVersion);
  return listInstalled();
}

type Notice = { kind: "ok" | "error"; text: string } | null;

const PERM_CLASS: Record<string, string> = { "data:read": "", "playback:control": "", network: "xv-chip--warn", storage: "", "layout:read": "" };

/** 一条贡献项的汇总文字（「面板 1 · 图层 2」）；没有贡献项返回空串 */
function contributesText(e: InstalledExt): string {
  const c = e.manifest.contributes;
  const parts: string[] = [];
  const add = (n: number | undefined, key: Parameters<typeof t>[0]) => {
    if (n) parts.push(t(key, { n }));
  };
  add(c.panels?.length, "ext.view.cPanels");
  add(c.layers?.length, "ext.view.cLayers");
  add(c.transforms?.length, "ext.view.cTransforms");
  add(c.dataSources?.length, "ext.view.cSources");
  if(c.mapProviders?.length)parts.push(t("map.base")+" × "+c.mapProviders.length);
  add(c.themes?.length, "ext.view.cThemes");
  if(c.windows?.length)parts.push(t("menu.view")+" × "+c.windows.length);
  if(c.languages?.length)parts.push(c.languages.map(l=>l.title).join(", "));
  return parts.join(t("common.listSep"));
}

function ExtCard({ ext }: { ext: InstalledExt }) {
  const blocked=blockedSources().includes(ext.from);
  const errors = errorsOf(ext.manifest.name);
  const denied = deniedOf(ext.manifest.name);
  return (
    <div className="xv-ext-card" data-ext-installed={ext.manifest.name} data-ext-enabled={ext.disabled ? "0" : "1"}>
      <div className="xv-ext-card__head">
        <span className="xv-ext-card__title">{ext.manifest.displayName}</span>
        <code className="xv-ext-card__id">
          {ext.manifest.name}@{ext.manifest.version}
        </code>
        {ext.dev ? <span className="xv-chip">{t("ext.view.dev")}</span> : null}
        <span className="xv-ext-card__actions">
          <Button size="sm" variant="ghost" disabled={blocked} data-ext-package-action="toggle" onClick={() => void setExtDisabled(ext.manifest.name, !ext.disabled)}>
            {ext.disabled ? t("ext.view.enable") : t("ext.view.disable")}
          </Button>
          <Button size="sm" variant="ghost" data-ext-package-action="remove" onClick={() => void removeExt(ext.manifest.name)}>
            {t("ext.view.remove")}
          </Button>
        </span>
      </div>
      {ext.manifest.description ? <div className="xv-ext-card__desc">{ext.manifest.description}</div> : null}
      <div className="xv-ext-card__row">
        <span className="xv-ext-card__label">{t("ext.view.perms")}</span>
        {ext.manifest.permissions.length === 0 ? (
          <span className="xv-ext-card__dim">{t("ext.view.noPerms")}</span>
        ) : (
          ext.manifest.permissions.map((p) => (
            <span key={p} className={`xv-chip${PERM_CLASS[p] ? ` ${PERM_CLASS[p]}` : ""}`} data-ext-perm={p}>
              {p}
            </span>
          ))
        )}
      </div>
      <div className="xv-ext-card__row">
        <span className="xv-ext-card__label">{t("ext.view.contrib")}</span>
        <span className="xv-ext-card__dim">{contributesText(ext) || t("ext.view.noContrib")}</span>
        {ext.manifest.hosts?.length ? <span className="xv-ext-card__dim">{t("ext.view.hosts", { n: ext.manifest.hosts.length })}</span> : null}
      </div>
      <div className="xv-ext-card__row">
        <span className="xv-ext-card__label">{t("ext.view.from")}</span>
        <span className="xv-ext-card__from" title={ext.from}>
          {ext.from || "—"}
        </span>
      </div>
      {ext.manifest.author&&<div>{t("ext.author")} · {ext.manifest.author}</div>}
      {!isOfficial(ext.from)&&<Button size="sm" variant="ghost" onClick={()=>void blockSource(ext.from,!blocked)}>
        {t(blocked?"ext.allowOrigin":"ext.denyOrigin")}</Button>}
      {!ext.disabled&&<PluginPreferences ext={ext.manifest.name}/>}
      {denied.size > 0 ? (
        <div className="xv-ext-card__row" data-ext-denied={ext.manifest.name}>
          <span className="xv-ext-card__label">{t("ext.view.denied")}</span>
          {[...denied].map(([method, n]) => (
            <code key={method} className="xv-ext-card__dim">
              {method} ×{n}
            </code>
          ))}
        </div>
      ) : null}
      {errors.length > 0 ? (
        <details className="xv-ext-card__issues">
          <summary>{t("ext.view.errors", { count: errors.length })}</summary>
          <ul>
            {errors.map((m, i) => (
              <li key={`${i}-${m.slice(0, 24)}`}>{m}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="xv-ext-install">
      <span className="xv-ext-install__label">{label}</span>
      {children}
    </div>
  );
}

export function ExtManagerView() {
  const installed = useInstalled();
  const [query,search]=useState("");
  const match=(...fields:unknown[])=>fields.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState("");
  const [url, setUrl] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const run = async (what: string, fn: () => Promise<{ manifest: { displayName: string } } | void | null | InstalledExt>) => {
    setBusy(what);
    try {
      const r = await fn();
      setNotice({ kind: "ok", text: r ? t("ext.view.installed", { name: r.manifest.displayName }) : "" });
    } catch (e) {
      setNotice({ kind: "error", text: t("ext.view.failed", { message: e instanceof Error ? e.message : String(e) }) });
    } finally {
      setBusy("");
    }
  };

  const installFile = (file: File | null) => {
    if (!file) return;
    void run("file", async () => installExt(new Uint8Array(await file.arrayBuffer()), { from: file.name,review:true }));
  };
  const installUrl = () => {
    const u = url.trim();
    if (!u) return;
    void run("url", async () => installExt(await fetchBytes(u), { from: u,review:true }));
  };

  // Bind installation to the loaded catalog even while the URL field is being edited.
  const generation=useRef(0);
  const [loadedUrl,setLoadedUrl]=useState("");
  const [regUrl, setRegUrl] = useState(DEFAULT_REGISTRY_URL);
  const [registry, setRegistry] = useState<{ loading: boolean; data: ExtRegistry | null; error: string }>({ loading: false, data: null, error: "" });
  const loadRegistry = (u: string) => {
    const id=++generation.current;
    setRegistry({ loading: true, data: null, error: "" });
    void fetchRegistry(u)
      .then((data) => {if(id!==generation.current)return;setLoadedUrl(data.bundled?BUNDLED_REGISTRY_URL:u);setRegistry({ loading: false, data, error: "" });})
      .catch((e: unknown) => id===generation.current && setRegistry({ loading: false, data: null, error: e instanceof Error ? e.message : String(e) }));
  };
  useEffect(() => {
    loadRegistry(DEFAULT_REGISTRY_URL);
    return ()=>{generation.current++;};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const installedByName = new Map(installed.map((e) => [e.manifest.name, e]));

  return (
    <div className="xv-ext-manager">
      <div className="xv-ext-manager__intro">{t("ext.view.intro")}</div>

      <Row label={t("ext.view.installFile")}>
        <input
          ref={fileRef}
          type="file"
          accept=".xvext,application/zip"
          className="xv-input"
          data-ext-package="file"
          disabled={busy !== ""}
          onChange={(e) => {
            installFile(e.target.files?.[0] ?? null);
            e.target.value = "";
          }}
        />
      </Row>
      <Row label={t("ext.view.installUrl")}>
        <input
          className="xv-input xv-ext-manager__url"
          value={url}
          data-ext-package="url"
          placeholder={t("ext.view.urlPlaceholder")}
          disabled={busy !== ""}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") installUrl();
          }}
        />
        <Button size="sm" data-ext-package="install" disabled={busy !== ""} onClick={installUrl}>
          {t("ext.view.install")}
        </Button>
      </Row>
      {notice ? (
        <div className={`xv-ext-notice${notice.kind === "error" ? " xv-ext-notice--error" : ""}`} role="status" data-ext-package-notice={notice.kind}>
          {notice.text}
        </div>
      ) : null}

      <div className="xv-section-title xv-ext-manager__section"><a href={"https://traxis.zeadix.com/"+getLocale()+"/plugins/"} target="_blank" rel="noreferrer">{t("ext.view.registry")} ↗</a></div>
      <div className="xv-ext-install">
        <input
          className="xv-input xv-ext-manager__url"
          value={regUrl}
          data-ext-package="registry-url"
          placeholder={t("ext.view.registryPlaceholder")}
          onChange={(e) => setRegUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") loadRegistry(regUrl.trim() || DEFAULT_REGISTRY_URL);
          }}
        />
        <Button size="sm" data-ext-package="registry-refresh" disabled={registry.loading} onClick={() => loadRegistry(regUrl.trim() || DEFAULT_REGISTRY_URL)}>
          {registry.loading ? t("ext.view.loading") : t("ext.view.refresh")}
        </Button>
      </div>
      {registry.data?.bundled && <p role="status">{t("ext.bundled")}</p>}
      {registry.error ? <div className="xv-ext-notice xv-ext-notice--error">{t("ext.view.registryFailed", { message: registry.error })}</div> : null}
      {registry.data && registry.data.extensions.length === 0 ? <div className="xv-ext-manager__empty">{t("ext.view.registryEmpty")}</div> : null}
      <input className="xv-input" aria-label={t("ext.lookup")} placeholder={t("ext.lookup")} value={query} onChange={e=>search(e.target.value)}/>
      {blockedSources().map(source=><Button key={source} size="sm" onClick={()=>void blockSource(source,false)}>{t("ext.allowOrigin")} · {source}</Button>)}
      {registry.data?.extensions.some(newer)&&<p role="status">{t("ext.updates")}</p>}
      {registry.data?.extensions.filter(e=>match(e.name,e.title,e.description,e.permissions)).sort((a,b)=>Number(newer(b))-Number(newer(a))).map((entry) => {
        const have = installedByName.get(entry.name);
        const same = have&&!newer(entry);
        return (
          <div key={entry.name} className="xv-ext-reg-row" data-ext-registry-entry={entry.name}>
            <span className="xv-ext-reg-row__title">{entry.title ?? entry.name}{have&&!same&&<small> · {have.manifest.version} → {entry.version}</small>}</span>
            <code className="xv-ext-card__id">
              {entry.name}@{entry.version ?? "?"}
            </code>
            <span className="xv-ext-card__desc">{entry.description}</span>
            <span className="xv-ext-reg-row__action">
              {same ? (
                <span className="xv-chip xv-chip--ok">{t("ext.view.installedMark")}</span>
              ) : (
                <Button
                  size="sm"
                  data-ext-package-install={entry.name}
                  disabled={busy !== ""}
                  onClick={() =>
                    void run(entry.name, async () => {
                      return installFromRegistry(loadedUrl,entry);
                    })
                  }
                >
                  {have ? t("ext.view.update") : t("ext.view.install")}
                </Button>
              )}
            </span>
          </div>
        );
      })}

      <div className="xv-section-title xv-ext-manager__section">{t("ext.view.installedTitle", { count: installed.length })}</div>
      {installed.length === 0 ? <div className="xv-ext-manager__empty">{t("ext.view.none")}</div> : installed.filter(e=>match(e.manifest.name,e.manifest.displayName,e.manifest.author,e.manifest.permissions)).map((e) => <ExtCard key={e.manifest.name} ext={e} />)}

      <details className="xv-ext-manager__how">
        <summary>{t("ext.view.develop")}</summary>
        <p>{t("ext.view.how")}</p>
      </details>
    </div>
  );
}
