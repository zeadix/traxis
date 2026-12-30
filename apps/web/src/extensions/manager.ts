/**
 * 扩展管理（X1）：已安装扩展的落盘（IndexedDB）、启动、贡献项索引。
 *
 * 一个已安装的扩展 = 清单 + 入口模块源码 + 来源。有后台贡献（图层 / 转换 / 数据源）的扩展有一个不显示的沙箱；
 * 面板实例的沙箱由 SandboxPanel 按需开（一个实例一个）。
 *
 * 这里不碰 React；界面通过 subscribeExt 听变更。应用侧的数据访问经 host.ts 的 ExtHostBindings。
 */
import type { ExtContributes, ExtDependency, ExtManifest } from "./manifest";
import { parseExtManifest, satisfiesRange, matchesListing } from "./manifest";
import { broadcastToSandboxes, currentThemeTokens, extHostBindings, Sandbox } from "./host";
import type { ExtPublished } from "./host";
import { MAX_EXTENSION_BYTES, readBounded, unzipAll } from "./zipStore";
import { checkModelArchive, MODEL_PACK_LIMIT, parseModelSpecs } from "./modelManifest";
import type { ModelSpec } from "../models/types";
import { t,getLocale,setDictionaries,setLocale } from "../i18n";
import {syncPluginIcons} from "../ui/Icon";
import {DEFAULT_SKIN,getSkin,setSkin} from "../theme";
import type {Point,Entry} from "./contributions";
import {cmpSemver} from "./manifest";
import {activePackages,dependencyProblem} from "./packageLifecycle";
import {publisherPin,verifyPublisherClaim} from "./publisherTrust";
import words from "./modelPackText.json";

const packageText = (key: "dependencyMissing" | "rollback" | "rollbackUnavailable" | "publisherRequired" | "publisherInvalid") =>
  words[key][["zh", "en", "de", "fr", "ja"].indexOf(getLocale())] ?? words[key][1];

export type Contribution=Entry & {ext:string;uid:string;kind:Point};
const registry=new Map<Point,Contribution[]>();
export function contributions(kind:Point):Contribution[]{
  const existing=registry.get(kind);
  if(existing)return existing;
  const list=enabledExts().flatMap(({manifest:m})=>(m.contributes[kind]??[]).map(row=>({
    ...row,kind,ext:m.name,uid:m.name+"/"+row.id,
  })));
  registry.set(kind,list);
  return list;
}

type Preferences={peers?:string;order?:number;pin?:boolean;hidden?:string[];values?:Record<string,string>};
const cachedPrefs=new Map<string,Preferences>();
export const preferences=(ext:string):Preferences=>{
  const value=cachedPrefs.get(ext);
  if(value)return value;
  try{
    const prefs=JSON.parse(localStorage.getItem("xv.preferences."+ext)??"{}")??{};
    cachedPrefs.set(ext,prefs);
    return prefs;
  }catch{return {};}
};
export function savePreferences(ext:string,patch:Preferences){
  const pref={...preferences(ext),...patch};
  cachedPrefs.set(ext,pref);
  try{localStorage.setItem("xv.preferences."+ext,JSON.stringify(pref));}catch{/* session only */}
  if(backgrounds.has(ext))backgrounds.get(ext)!.peers=pref.peers??"";
  if (session?.owner.manifest.name === ext) {
    session.owner.peers = pref.peers ?? "";
    session.owner.emit("settings", extensionSettings(ext));
  }
  notify();
}
export function blockedSources():string[]{
  try{return JSON.parse(localStorage.getItem("xv.ext.blocked")??"[]");}catch{return [];}
}
export async function blockSource(source:string,block:boolean){
  const others=blockedSources().filter(s=>s!==source);
  localStorage.setItem("xv.ext.blocked",JSON.stringify(block?[...others,source]:others));
  if(block)await Promise.all(enabledExts().filter(e=>e.from===source).map(e=>setExtDisabled(e.manifest.name,true)));
  notify();
}
let available:RegistryEntry[]=[];
export const hasExtensionUpdates=()=>available.some(newer);
export async function refreshUpdates(){
  if(!listInstalled().length)return;
  try{const catalog=await fetchRegistry(DEFAULT_REGISTRY_URL);if(catalog.bundled&&!available.length){available=catalog.extensions;notify("catalog");}}catch{/* offline */}
}
export const pluginActions=()=> (["windows","dialogs","commands","analyzers","recorders","exporters"] as const).flatMap(contributions);
export const newer=(entry:RegistryEntry)=>!!entry.version&&!!getExt(entry.name)&&cmpSemver(entry.version,getExt(entry.name)!.manifest.version)>0;
export function extensionSettings(ext:string,panel?:string,settings?:Record<string,unknown>){
  const values=preferences(ext).values??{};
  const fields = getExt(ext)?.manifest.contributes.settings ?? [];
  return Object.fromEntries(fields.filter(c=>!c.panel||c.panel===panel)
    .map(c=>[c.id,String((c.panel?settings?.["extension."+c.id]:values[c.id])??c.initial??"")]));
}
let restored=false;
export function syncResources(ready=false){
  const packs=contributions("languages");
  setDictionaries(new Map(packs.map(p=>[p.locale!,p.strings??{}])));
  if(ready&&!restored){
    restored=true;
    try{
      const id=localStorage.getItem("xv-lang");
      if(!new URLSearchParams(location.search).has("lang")&&packs.some(p=>p.locale===id))setLocale(id!);
    }catch{/* session only */}
  }
  if(restored&&getSkin().includes(".")&&!extThemes().some(p=>p.skin===getSkin()))setSkin(DEFAULT_SKIN);
  for(const [name,sb] of backgrounds)sb.emit("settings",extensionSettings(name));
}


export interface ModelRevision {
  manifest: ExtManifest;
  packageBytes?: number;
  sha256?: string;
}
interface PackageRevision extends ModelRevision {
  /** 入口模块源码 */
  source: string;
  /** 来源说明（注册表地址 / 文件名 / ?ext= 的地址） */
  from: string;
  installedAt: number;
  publisherFingerprint?: string;
}
export interface InstalledExt extends PackageRevision {
  /** Retain immutable geometry parameters for layouts pinned to older revisions. */
  modelHistory?: ModelRevision[];
  /** One locally installed executable revision, available offline. */
  previousVersion?: PackageRevision;
  /** 关掉的扩展不启动、不出现在菜单里（留着以便再打开） */
  disabled: boolean;
  /** ?ext= 来的：只在这次会话里，不落盘 */
  dev?: boolean;
}

export interface ExtPanelEntry {
  /** `<扩展名>/<type>`：布局里写的面板类型 */
  type: string;
  ext: string;
  /** 扩展内的短名 */
  panel: string;
  icon?:string;
  category?:string;
  title: string;
  description?: string;
  permissions: string[];
}

export interface RegistryEntry {
  name: string;
  title?: string;
  description?: string;
  version?: string;
  url: string;
  sha256?: string;
  permissions?: string[];
  homepage?: string;
  models?: ModelSpec[];
  author?: string;
  license?: string;
  bytes?: number;
  signature?: string;
}

/** 静态注册表（registry.json）的形状。任何人都能自建一个，托管在任何静态空间上。 */
export interface ExtRegistry {
  schema: 1;
  updated?: string;
  bundled?: boolean;
  /** Official catalog can explicitly withdraw names, distinct from a partial mirror. */
  withdrawn?: string[];
  extensions: RegistryEntry[];
}

/** 官方注册表：官网在线目录，无法连接时使用构建时附带的同源副本。 */
export const BUNDLED_REGISTRY_URL = new URL("registry/registry.json", document.baseURI).href;
export const DEFAULT_REGISTRY_URL = "https://traxis.zeadix.com/plugins/registry.json";
export const isOfficial=(url:string)=>url===BUNDLED_REGISTRY_URL||url===DEFAULT_REGISTRY_URL;

// ---- IndexedDB ----

const DB_NAME = "xvdata-extensions";
const DB_VERSION = 1;
const STORE = "extensions";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "manifest.name" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(t("ext.dbOpenFailed")));
  });
}

async function idbPut(value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(t("ext.dbWriteFailed")));
    });
  } finally {
    db.close();
  }
}

async function idbGetAll(): Promise<unknown[]> {
  const db = await openDb();
  try {
    return await new Promise<unknown[]>((resolve, reject) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error(t("ext.dbReadFailed")));
    });
  } finally {
    db.close();
  }
}

async function idbDelete(name: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(name);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(t("ext.dbDeleteFailed")));
    });
  } finally {
    db.close();
  }
}

// ---- sha256 ----

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- 状态 ----

const exts = new Map<string, InstalledExt>();
let activeExts = new Map<string, InstalledExt>();
const backgrounds = new Map<string, Sandbox>();
const errors = new Map<string, string[]>();
const listeners = new Set<() => void>();
let version = 0;
// A store refresh or a diagnostic badge must not revoke an installed
// provider's data subscriptions. Actual disable/removal still revokes them.
let providerRevision = 0;
export const providerVersion = () => providerRevision;

function notify(reason:"provider"|"catalog"|"diagnostic"="provider"): void {
  if (reason==="provider") providerRevision++;
  registry.clear();
  syncPluginIcons(contributions("icons"));
  version++;
  for (const fn of listeners) fn();
}

/** 听变更（安装 / 移除 / 启停 / 后台沙箱登记上新的贡献项） */
export function subscribeExt(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const extVersion = (): number => version;
export const listInstalled = (): InstalledExt[] => [...exts.values()].sort((a, b) => (a.manifest.name < b.manifest.name ? -1 : 1));
export const errorsOf = (name: string): string[] => errors.get(name) ?? [];

export const enabledExts = (): InstalledExt[] => listInstalled().filter((e) => activeExts.has(e.manifest.name));
export const getExt = (name: string): InstalledExt | null => exts.get(name) ?? null;
export const getActiveExt = (name: string): InstalledExt | undefined => activeExts.get(name);
export const missingPackageDependency = (ext: InstalledExt) => dependencyProblem(ext, getActiveExt);

let pendingMutation: Promise<unknown> = Promise.resolve();
function mutate<T>(action: () => Promise<T>): Promise<T> {
  const next = pendingMutation.then(action);
  pendingMutation = next.catch(() => {});
  return next;
}

async function syncRuntime() {
  const next = activePackages(exts.values());
  for (const [name, previous] of activeExts) {
    if (next.get(name) !== previous) stopExt(name);
  }
  activeExts = next;
  notify();
  for (const ext of next.values()) await startBackground(ext);
}

function requireDependencies(ext: InstalledExt) {
  const next = activePackages([...exts.values(), ext]);
  const missing = dependencyProblem(ext, name => next.get(name));
  if (missing) throw Error(packageText("dependencyMissing") + " " + missing.name + " " + missing.version);
}

function revision({ manifest, source, from, packageBytes, sha256, installedAt, publisherFingerprint }: InstalledExt): PackageRevision {
  return { manifest, source, from, packageBytes, sha256, installedAt, publisherFingerprint };
}

function samePublisher(a: PackageRevision, b: PackageRevision) {
  return a.manifest.author === b.manifest.author &&
    (a.from === b.from || (isOfficial(a.from) && isOfficial(b.from)));
}

const hasBackground = (m: ExtManifest): boolean => {
  const c: ExtContributes = m.contributes;
  return !!(c.commands?.length||c.analyzers?.length||c.recorders?.length||c.exporters?.length||c.imageOverlays?.length||c.mapLayers?.length||c.timelineTracks?.length||c.decoders?.length||c.derivedTopics?.length) || (c.layers?.length ?? 0) + (c.transforms?.length ?? 0) + (c.dataSources?.length ?? 0) > 0;
};

/** 菜单里的扩展面板：`<扩展名>/<type>` */
export function extPanelEntries(): ExtPanelEntry[] {
  const out: ExtPanelEntry[] = [];
  for (const e of enabledExts()) {
    for (const p of e.manifest.contributes.panels ?? []) {
      out.push({ type: `${e.manifest.name}/${p.type}`, ext: e.manifest.name, panel: p.type, icon:p.icon,category:p.category,title: p.title, description: p.description, permissions: e.manifest.permissions });
    }
  }
  return out;
}

export function findExtPanel(fullType: string): ExtPanelEntry | null {
  return extPanelEntries().find((p) => p.type === fullType) ?? null;
}

// ---- 安装 ----

export interface InstallOptions {
  from: string;
  /** 期望的 sha256（十六进制）：注册表条目 / 布局依赖里带的，对不上就拒装 */
  sha256?: string;
  dev?: boolean;
  review?:boolean;
  expectedName?:string;
  expectedVersion?:string;
  listing?:Pick<RegistryEntry,"author"|"permissions">;
  requireModels?:boolean;
  restoreModelVersion?:boolean;
  publisherListing?: RegistryEntry;
}

/**
 * 从 .xvext 的字节安装：核对 sha256 → 解包 → 校验清单 → 对引擎版本 → 落盘 → 启动后台贡献。
 * 同名的扩展会被这一份替换。
 */
export async function installExt(bytes: Uint8Array, opts: InstallOptions): Promise<InstalledExt> {
  return mutate(() => installPackage(bytes, opts));
}

async function installPackage(bytes: Uint8Array, opts: InstallOptions): Promise<InstalledExt> {
  if(blockedSources().includes(opts.from))throw Error(t("ext.blocked"));
  if (bytes.length > (opts.requireModels ? MODEL_PACK_LIMIT : MAX_EXTENSION_BYTES)) throw Error(t("ext.large"));
  if (opts.sha256) {
    const actual = await sha256Hex(bytes);
    if (actual !== opts.sha256.toLowerCase()) throw new Error(`sha256 对不上：期望 ${opts.sha256}，实际 ${actual}`);
  }
  const files = await unzipAll(bytes);
  const manifestBytes = files.get("manifest.json");
  if (!manifestBytes) throw new Error("包里没有 manifest.json");
  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch (e) {
    throw new Error(`manifest.json 不是合法的 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
  const parsed=parseExtManifest(manifestRaw);
  if (opts.requireModels && !parsed.contributes.models) throw Error("Expected a model pack");
  if (parsed.contributes.models) checkModelArchive(files, bytes.length);
  for(const lang of parsed.contributes.languages??[]){
    if(!lang.path)continue;
    const file=files.get(lang.path);
    if(!file||file.length>1024*1024)throw Error("locale "+lang.path);
    lang.strings=JSON.parse(new TextDecoder().decode(file));
  }
  const manifest=parseExtManifest(parsed);
  if(opts.listing && !matchesListing(manifest,opts.listing))throw Error(t("ext.registryShape"));
  if(opts.expectedName&&opts.expectedName!==manifest.name)throw Error("Extension name mismatch");
  if(opts.expectedVersion&&opts.expectedVersion!==manifest.version)throw Error("Extension version mismatch");
  const entry = manifest.contributes.models ? new Uint8Array() : files.get(manifest.entry)??(Object.keys(manifest.contributes).every(k=>k==="themes"||k==="languages")?new Uint8Array():undefined);
  if (!entry) throw new Error(`包里没有入口文件 ${manifest.entry}`);
  const source = new TextDecoder().decode(entry);
  if (source.length > 4 * 1024 * 1024) throw new Error(`入口文件太大（${(source.length / 1024 / 1024).toFixed(1)} MB，上限 4 MB）`);
  const pin = publisherPin(manifest.name);
  const listing = opts.publisherListing;
  if (listing?.signature && !pin) throw Error(packageText("publisherRequired"));
  if (pin) {
    if (!listing || !opts.sha256 || !listing.signature || manifest.contributes.models) throw Error(packageText("publisherRequired"));
    try {
      await verifyPublisherClaim(pin, opts.from, {
        name: manifest.name, version: manifest.version, author: manifest.author,
        sha256: opts.sha256, signature: listing.signature,
      });
    } catch {
      throw Error(packageText("publisherInvalid"));
    }
  }
  const old=getExt(manifest.name);
  if (old && opts.listing && isOfficial(opts.from) && isOfficial(old.from) && !old.dev &&
      old.manifest.version===manifest.version && old.sha256 && opts.sha256 &&
      old.sha256.toLowerCase()!==opts.sha256.toLowerCase()) throw Error(t("ext.registryShape"));
  const previous = old && cmpSemver(old.manifest.version,manifest.version)>0;
  const restoring=previous && opts.restoreModelVersion && manifest.contributes.models && old.manifest.contributes.models
    && isOfficial(old.from) && isOfficial(opts.from) && !old.dev;
  if(previous && opts.expectedVersion && !restoring)throw Error("Refusing a catalog downgrade");
  const rights=(m:ExtManifest)=>[...m.permissions,...(m.hosts??[]),...Object.keys(m.contributes)];
  const changed=old&&rights(manifest).some(k=>!rights(old.manifest).includes(k));
  const newOrigin=old&&((old.from!==opts.from&&!(isOfficial(old.from)&&isOfficial(opts.from)))||old.manifest.author!==manifest.author);
  if(opts.review||changed||newOrigin){
    const info=[manifest.name+" @ "+manifest.version,opts.from,rights(manifest).join(" · ")].join("\n");
    if(!window.confirm(t("ext.grant")+"\n"+info))throw Error(t("ext.cancel"));
  }
  const installed: InstalledExt = {
    manifest,
    packageBytes:bytes.length,
    source,
    from: opts.from,
    sha256: opts.sha256 ?? (manifest.contributes.models ? await sha256Hex(bytes) : undefined),
    installedAt: Date.now(),
    disabled: old?.disabled ?? false,
    dev: opts.dev,
    publisherFingerprint: pin?.fingerprint,
  };
  requireDependencies(installed);
  if (old?.manifest.contributes.models && manifest.contributes.models && !old.dev && !opts.dev) {
    const history=old.modelHistory??[];
    const known=[old,...history].find(r=>r.manifest.version===manifest.version);
    if (known) {
      if (known.sha256!==installed.sha256) throw Error("Model version conflict");
      return old;
    }
    if (history.reduce((total,r)=>total+(r.packageBytes??0),bytes.length+(old.packageBytes??0))>MAX_EXTENSION_BYTES)
      throw Error(t("ext.large"));
    if (previous) {
      if (newOrigin) throw Error("Refusing a model downgrade from a different source");
      // Explicitly restoring an older layout never changes the active version.
      const revision={manifest,packageBytes:bytes.length,sha256:installed.sha256};
      return putExt({...old,modelHistory:[...history,revision]},bytes);
    }
    installed.modelHistory=[{manifest:old.manifest,packageBytes:old.packageBytes,sha256:old.sha256},...history];
  }
  if (old && !old.dev && !opts.dev && !old.manifest.contributes.models && !manifest.contributes.models && !newOrigin) {
    if (cmpSemver(manifest.version, old.manifest.version) > 0) installed.previousVersion = revision(old);
    else if (manifest.version === old.manifest.version) installed.previousVersion = old.previousVersion;
  }
  return putExt(installed, bytes, !!newOrigin);
}

async function putExt(installed: InstalledExt, bytes?: Uint8Array, resetPreferences = false): Promise<InstalledExt> {
  if (!installed.dev) {
    await idbPut({ ...installed, bytes: bytes && !installed.manifest.contributes.models
      ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : undefined });
  }
  if (resetPreferences) clearPreferences(installed.manifest.name);
  exts.set(installed.manifest.name, installed);
  errors.delete(installed.manifest.name);
  await syncRuntime();
  return installed;
}

function clearPreferences(name: string) {
  cachedPrefs.delete(name);
  try { localStorage.removeItem("xv.preferences." + name); } catch { /* Session only. */ }
}

export function rollbackExt(name: string): Promise<InstalledExt> {
  return mutate(async () => {
    const old = getExt(name);
    const previous = old?.previousVersion;
    const pin = publisherPin(name);
    if (!old || !previous || blockedSources().includes(previous.from) ||
        (isOfficial(previous.from) && withdrawn.has(name)) ||
        (pin && (previous.publisherFingerprint !== pin.fingerprint || previous.from !== pin.registry ||
                 previous.manifest.author !== pin.author))) throw Error(packageText("rollbackUnavailable"));
    const restored = { ...previous, installedAt: Date.now(), disabled: old.disabled };
    requireDependencies(restored);
    const permissions = [...previous.manifest.permissions, ...(previous.manifest.hosts ?? [])].join(" · ");
    if (!window.confirm(packageText("rollback") + " " + name + " " + old.manifest.version + " → " +
        previous.manifest.version + (permissions ? "\n" + permissions : ""))) throw Error(t("ext.cancel"));
    return putExt(restored);
  });
}

/** 启动时：把落盘的扩展读回来并启动 */
export async function loadInstalledExts(onInvalid: (message: string) => void): Promise<void> {
  return mutate(() => readInstalledExts(onInvalid));
}

async function readInstalledExts(onInvalid: (message: string) => void): Promise<void> {
  let rows: unknown[];
  try {
    rows = await idbGetAll();
  } catch {
    return; // 存储不可用（隐私模式）：当作没装
  }
  for (const row of rows) {
    const r = row as Partial<InstalledExt> & { manifest?: ExtManifest };
    if (!r.manifest || typeof r.source!=="string") continue;
    try {
      const manifest = parseExtManifest(r.manifest);
      if (manifest.contributes.models && (r.source !== "" || (r.packageBytes ?? Infinity) > MODEL_PACK_LIMIT)) throw Error("Invalid stored model pack");
      const installed: InstalledExt = { manifest, source: r.source, packageBytes:r.packageBytes, from: r.from ?? "", sha256: r.sha256, installedAt: r.installedAt ?? 0, disabled: !!r.disabled||blockedSources().includes(r.from??""),
        publisherFingerprint: /^[a-f0-9]{64}$/.test(r.publisherFingerprint ?? "") ? r.publisherFingerprint : undefined };
      if (manifest.contributes.models && r.modelHistory) {
        const seen = new Set([manifest.version]);
        installed.modelHistory=r.modelHistory.map(({manifest:prior,packageBytes,sha256})=>{
          const saved=parseExtManifest(prior);
          if (!saved.contributes.models || saved.name!==manifest.name || seen.has(saved.version) ||
              !packageBytes || packageBytes>MODEL_PACK_LIMIT) throw Error("Invalid stored model revision");
          seen.add(saved.version);
          return {manifest:saved,packageBytes,sha256};
        });
      }
      if (!manifest.contributes.models && r.previousVersion && typeof r.previousVersion.source === "string" &&
          r.previousVersion.source.length <= 4 * 1024 * 1024 && typeof r.previousVersion.from === "string") {
        try {
          const prior = {...r.previousVersion, manifest: parseExtManifest(r.previousVersion.manifest)};
          if (prior.manifest.name === manifest.name && !prior.manifest.contributes.models &&
              cmpSemver(prior.manifest.version, manifest.version) < 0 && samePublisher(prior, installed)) {
            installed.previousVersion = prior;
          }
        } catch { /* The current version remains available. */ }
      }
      exts.set(manifest.name, installed);
    } catch (e) {
      const name = String(r.manifest?.name ?? "?");
      const message = t("ext.badStored", { message: e instanceof Error ? e.message : String(e) });
      noteError(name, message);
      onInvalid(name + " · " + message);
    }
  }
  await syncRuntime();
}

function noteError(name: string, message: string): void {
  const list = errors.get(name) ?? [];
  if(list.length>=20)return;
  list.push(message);
  errors.set(name, list);
  console.warn(`[xv-ext:${name}] ${message}`);
  notify("diagnostic");
  if(list.length===20&&getExt(name)&&!getExt(name)?.disabled)void setExtDisabled(name,true);
}

export async function removeExt(name: string): Promise<void> {
  return mutate(async () => {
    await idbDelete(name);
    exts.delete(name);
    clearPreferences(name);
    errors.delete(name);
    await syncRuntime();
  });
}

export async function setExtDisabled(name: string, disabled: boolean): Promise<void> {
  return mutate(() => updateExtDisabled(name, disabled));
}

async function updateExtDisabled(name: string, disabled: boolean): Promise<void> {
  const e = exts.get(name);
  if (!e) return;
  if(!disabled&&blockedSources().includes(e.from))return;
  if (!e.dev) {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        const store = tx.objectStore(STORE);
        const req = store.get(name);
        req.onsuccess = () => {
          const row = req.result as Record<string, unknown> | undefined;
          if (row) {
            row.disabled = disabled;
            store.put(row);
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error(t("ext.dbWriteFailed")));
      });
    } finally {
      db.close();
    }
  }
  if (!disabled) errors.delete(name);
  exts.set(name, { ...e, disabled });
  await syncRuntime();
}

function stopExt(name: string): void {
  if(session?.owner.manifest.name===name)closeExtSourceSession();
  backgrounds.get(name)?.dispose();
  backgrounds.delete(name);
  dropLayersOf(name);
  dropTransformCacheOf(name);
}

/** 后台沙箱：有图层 / 转换 / 数据源贡献的扩展才开 */
async function startBackground(installed: InstalledExt): Promise<Sandbox> {
  let sb = backgrounds.get(installed.manifest.name);
  if (sb) return sb;
  if (!hasBackground(installed.manifest)) return null as unknown as Sandbox;
  sb = new Sandbox({ manifest: installed.manifest, source: installed.source, settings:extensionSettings(installed.manifest.name), mount: null }, { onError: (m) => noteError(installed.manifest.name, m) });
  sb.peers=preferences(installed.manifest.name).peers??"";
  backgrounds.set(installed.manifest.name, sb);
  const name = installed.manifest.name;
  await sb.ready;
  // 清单里声明了、运行时却没登记的贡献项：记一条，免得界面上看着有、用起来没有
  const c = installed.manifest.contributes;
  sb.emit("settings",extensionSettings(name));
  if(backgrounds.get(name)!==sb)return sb;
  const missing = [
    ...[...c.commands??[],...c.analyzers??[],...c.exporters??[],...c.recorders??[]].filter(x=>!sb.registered.has("command:"+x.id)).map(x=>"command:"+x.id),
    ...[...c.imageOverlays??[],...c.mapLayers??[],...c.timelineTracks??[]].filter(x=>!sb.registered.has("draw:"+x.id)).map(x=>"draw:"+x.id),
    ...(c.decoders??[]).filter(x=>!sb.registered.has("transform:"+x.id)).map(x=>"decoder:"+x.id),
    ...(c.derivedTopics??[]).filter(x=>!sb.registered.has("derive:"+x.id)).map(x=>"derive:"+x.id),
    ...(c.layers ?? []).filter((l) => !sb.registered.has(`layer:${l.name}`)).map((l) => t("ext.whatLayer", { name: l.name })),
    ...(c.transforms ?? []).filter((x) => !sb.registered.has(`transform:${x.name}`)).map((x) => t("ext.whatTransform", { name: x.name })),
    ...(c.dataSources ?? []).filter((d) => !sb.registered.has(`datasource:${d.id}`)).map((d) => t("ext.whatSource", { id: d.id })),
  ];
  if (missing.length) noteError(name, t("ext.notRegistered", { list: missing.join(t("ext.listSep")) }));
  if (c.layers?.length) void pumpLayers(extHostBindings()?.playbackState().timeNs ?? 0);
  notify();
  return sb;
}

export const backgroundOf = (name: string): Sandbox | null => backgrounds.get(name) ?? null;

/** 面板实例的沙箱由 SandboxPanel 开；这里只是让实例的错误也记到扩展名下 */
export const noteExtError = (name: string, message: string): void => noteError(name, message);

// ---- 图层（X1：3D 图层贡献） ----

const layerCache = new Map<string, { entities: unknown[]; json: string }>();
const layerSubscriptions = new Set<() => void>();
let layerChain: (() => void)[] = [];
let layerStarted = false;

/** 场景重建时同步取：上一次播放头推进时各扩展图层算出来的实体（结果按时间缓存，见 pumpLayers） */
export function extLayerEntities(): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const { entities } of layerCache.values()) out.push(...(entities as Record<string, unknown>[]));
  return out;
}

/** 某个图层的实体单独取（给 e2e 与「扩展」视图看） */
export const extLayerOf = (name: string): unknown[] => layerCache.get(name)?.entities ?? [];

/** 播放头推进时让各扩展的图层重算；结果变了才通知场景重建（订阅方自己再调 extLayerEntities） */
let pumping=false;
let queued:number|undefined;
export async function pumpLayers(timeNs:number){
  if(pumping){queued=timeNs;return;}
  pumping=true;
  try{await buildLayers(timeNs,generation);}
  finally{
    pumping=false;
    const next=queued;
    queued=undefined;
    if(next!==undefined)void pumpLayers(next);
  }
}
async function buildLayers(timeNs: number,epoch:number): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const e of enabledExts()) {
    const sb = backgrounds.get(e.manifest.name);
    if (!sb) continue;
    for (const l of e.manifest.contributes.layers ?? []) {
      if (!sb.registered.has(`layer:${l.name}`)) continue;
      const key = `${e.manifest.name}/${l.name}`;
      jobs.push(
        sb
          .invoke<unknown>(`layer:${l.name}`, { timeNs })
          .then((r) => {
            if(epoch!==generation||backgrounds.get(e.manifest.name)!==sb)return;
            const entities = Array.isArray(r) ? r : [];
            const json = JSON.stringify(entities);
            const prev = layerCache.get(key);
            if (!prev || prev.json !== json) {
              layerCache.set(key, { entities, json });
              bumpLayers();
            }
          })
          .catch((err: Error) => noteError(e.manifest.name, t("ext.layerFailed", { name: l.name, message: err.message }))),
      );
    }
  }
  await Promise.all(jobs);
}

function bumpLayers(): void {
  for (const fn of layerSubscriptions) fn();
}

export function subscribeExtLayers(fn: () => void): () => void {
  layerSubscriptions.add(fn);
  return () => {
    layerSubscriptions.delete(fn);
  };
}

function dropLayersOf(name: string): void {
  for (const k of [...layerCache.keys()]) if (k.startsWith(`${name}/`)) layerCache.delete(k);
  bumpLayers();
}

/** 把图层接到播放头上：应用启动时调一次 */
export function startLayerPump(): void {
  if (layerStarted) return;
  layerStarted = true;
  const b = extHostBindings();
  if (b) {
    layerChain.push(b.onPlayhead((s) => broadcastToSandboxes("time", s)));
    layerChain.push(b.onPlayhead((s) => void pumpLayers(s.timeNs)));
    layerChain.push(b.onSourceChange((info) => broadcastToSandboxes("source", info ? { channels: info.channels, startNs: info.startNs, endNs: info.endNs } : null)));
  }
}

export function stopLayerPump(): void {
  layerStarted = false;
  for (const unsubscribe of layerChain.splice(0)) unsubscribe();
  resetExtensionData();
}

/** 主题 / 皮肤换了：应用调一次，各沙箱拿到新的令牌 */
export function extThemeChanged(): void {
  broadcastToSandboxes("theme", currentThemeTokens());
}

// ---- 转换器（X1.5） ----

interface TransformEntry {
  ext: string;
  name: string;
  topicPattern: string;
  sandbox: Sandbox;
}

/** 按登记顺序；同名（不同扩展）各自生效，链式往后传 */
export function extTransforms(): TransformEntry[] {
  const out: TransformEntry[] = [];
  for (const e of enabledExts()) {
    const sb = backgrounds.get(e.manifest.name);
    if (!sb) continue;
    if(!e.manifest.permissions.includes("data:read"))continue;
    for(const row of e.manifest.contributes.decoders??[])if(sb.registered.has("transform:"+row.id))
      out.push({ext:e.manifest.name,name:row.id,topicPattern:row.topic!,sandbox:sb});
    for (const tr of e.manifest.contributes.transforms ?? []) if (sb.registered.has(`transform:${tr.name}`)) out.push({ ext: e.manifest.name, name: tr.name, topicPattern: tr.topicPattern, sandbox: sb });
  }
  return out;
}

export const topicMatches = (topic: string, pattern: string): boolean => pattern === "*" || topic === pattern || topic.startsWith(pattern);

const transformCache = new Map<string,string>();
const pendingTransforms=new Map<string,Set<()=>void>>();
let generation=0;
export function resetExtensionData(){
  generation++;
  queued = undefined;
  pendingTransforms.clear();
  transformCache.clear();
  layerCache.clear();
  bumpLayers();
}

/**
 * 对一条消息跑所有匹配的转换器，返回最终的文本（没有匹配的转换器时原样返回、不异步）。
 * `onLate`：结果要等沙箱时（第一次见到这条消息）先按原文返回，算完后再调它一次让调用方重取。
 */
export function applyExtTransforms(topic: string, channelId: number, tNs: number, base64: string, onLate?: () => void): string {
  const chain = extTransforms().filter((tr) => topicMatches(topic, tr.topicPattern));
  if (chain.length === 0) return base64;
  const key = `${topic}|${channelId}|${tNs}|${base64}|${chain.map((c) => `${c.ext}/${c.name}`).join(",")}`;
  const hit = transformCache.get(key);
  if (hit !== undefined) return hit;
  const pending=pendingTransforms.get(key);
  if(pending){if(onLate)pending.add(onLate);return base64;}
  if(pendingTransforms.size>=12)return base64;
  const epoch=generation;
  const callbacks=new Set(onLate?[onLate]:[]);
  pendingTransforms.set(key,callbacks);
  void (async () => {
    let cur = base64;
    for (const tr of chain) {
      try {
        const r = await tr.sandbox.invoke<string>(`transform:${tr.name}`, { base64: cur, meta: { topic, channelId } });
        if(typeof r==="string"){
          try{atob(r);cur=r;}catch{
            const bytes=new TextEncoder().encode(r);
            let binary="";
            for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
            cur=btoa(binary);
          }
        }
      } catch (e) {
        noteError(tr.ext, t("ext.transformFailed", { name: tr.name, message: e instanceof Error ? e.message : String(e) }));
      }
    }
    if(epoch!==generation||pendingTransforms.get(key)!==callbacks)return;
    pendingTransforms.delete(key);
    // Bound retained input and output together. Keep the latest result even when it
    // exceeds the budget so the next render does not repeatedly submit the same job.
    let length = key.length + cur.length;
    for (const [input, output] of transformCache) length += input.length + output.length;
    while (transformCache.size && (length > 8 * 1024 * 1024 || transformCache.size >= 32)) {
      const oldest = transformCache.keys().next().value!;
      length -= oldest.length + transformCache.get(oldest)!.length;
      transformCache.delete(oldest);
    }
    transformCache.set(key,cur);
    for(const cb of callbacks)cb();
  })();
  return base64;
}

function dropTransformCacheOf(name: string): void {
  if(name){transformCache.clear();pendingTransforms.clear();}
}

// ---- 数据源（X1.4） ----

export interface ExtDataSourceEntry {
  ext: string;
  id: string;
  title: string;
  schemes?: string[];
  sandbox: Sandbox;
}

export function extDataSources(): ExtDataSourceEntry[] {
  const out: ExtDataSourceEntry[] = [];
  for (const e of enabledExts()) {
    const sb = backgrounds.get(e.manifest.name);
    if (!sb) continue;
    for (const d of e.manifest.contributes.dataSources ?? []) if (sb.registered.has(`datasource:${d.id}`)) out.push({ ext: e.manifest.name, id: d.id, title: d.title, schemes: d.schemes, sandbox: sb });
  }
  return out;
}

/** 地址是不是交给了某个数据源扩展：`<id>:<...>` 形式直接认，否则逐个 probe */
export async function resolveExtDataSource(url: string): Promise<ExtDataSourceEntry | null> {
  const list = extDataSources();
  if (list.length === 0) return null;
  const m = /^([a-z0-9][a-z0-9-]*):(.*)$/.exec(url);
  if (m && !/^https?$/.test(m[1])) {
    const direct = list.find((d) => d.id === m[1]);
    if (direct) return direct;
  }
  // Avoid broadcasting signed URL parameters and connection details to unrelated plugins.
  if (m && !/^https?$/.test(m[1])) return null;
  const probePath = url.split(/[?#]/, 1)[0].split("/").pop() ?? "";
  for (const d of list) {
    try {
      const ok = await d.sandbox.invoke<unknown>(`datasource:${d.id}:probe`, { url:probePath });
      if (ok) return d;
    } catch {
      /* 这个不认，问下一个 */
    }
  }
  return null;
}

export interface ExtSourceSession {
  publish(m: ExtPublished): boolean;
  finish(): void;
}

let session: (ExtSourceSession & {owner:Sandbox}) | null = null;

/** 认了某个地址的数据源扩展开始打开；它推来的消息交给这里的 session（publish / finish 由宿主在扩展调用时转过来） */
export async function openExtDataSource(entry: ExtDataSourceEntry, url: string, hooks: ExtSourceSession,file?:File): Promise<void> {
  closeExtSourceSession();
  const installed=getActiveExt(entry.ext);
  if(!installed||entry.sandbox!==backgroundOf(entry.ext))throw Error(t("ext.sandbox.closed"));
  // A new source gets a fresh publisher, including when the same URL is opened twice.
  const owner=new Sandbox({manifest:installed.manifest,source:installed.source,settings:extensionSettings(entry.ext)},{onError:msg=>noteError(entry.ext,msg)});
  session = {...hooks,owner};
  owner.peers=preferences(entry.ext).peers??"";
  owner.publisher=session;
  const inner = url.startsWith(`${entry.id}:`) ? url.slice(entry.id.length + 1) : url;
  const active=session;
  try{
    await owner.invoke("datasource:"+entry.id+":open",{url:file?.name??inner,file});
    if(session===active&&!owner.publisher)closeExtSourceSession();
  }
  catch(error){if(session===active)closeExtSourceSession();throw error;}

}

export const currentExtSourceSession = (): ExtSourceSession | null => session;
export const closeExtSourceSession = (): void => {
  session?.owner.dispose();
  session = null;
};

// ---- 主题（X1.6） ----

export interface ExtThemeEntry {
  /** 落到 <html data-skin> 上的值 */
  skin: string;
  ext: string;
  id: string;
  title: string;
}

/** 皮肤的标识：`<扩展名>.<id>`（小写字母数字与 . - ） */
export function extThemes(): ExtThemeEntry[] {
  const out: ExtThemeEntry[] = [];
  for (const e of enabledExts()) for (const th of e.manifest.contributes.themes ?? []) out.push({ skin: `${e.manifest.name}.${th.id}`, ext: e.manifest.name, id: th.id, title: th.title });
  return out;
}

/** 把各扩展的令牌写进 <style>（皮肤走现有的 data-skin 机制，不另起一套） */
export function applyExtThemes(): void {
  for (const old of document.querySelectorAll("style[data-xv-ext-theme]")) old.remove();
  for (const e of enabledExts()) {
    for (const th of e.manifest.contributes.themes ?? []) {
      const style = document.createElement("style");
      style.dataset.xvExtTheme = `${e.manifest.name}.${th.id}`;
      const decls = Object.entries(th.tokens)
        .map(([k, v]) => `  ${k}: ${v};`)
        .join("\n");
      style.textContent = `:root[data-skin="${e.manifest.name}.${th.id}"] {\n${decls}\n}`;
      for(const mode of ["light","dark"] as const)if(th[mode]){
        const vars=Object.entries(th[mode]!).map(([k,v])=>k+":"+v+";").join("");
        style.textContent+='\n:root[data-skin="'+style.dataset.xvExtTheme+'"][data-theme="'+mode+'"]{'+vars+'}';
      }
      document.head.appendChild(style);
    }
  }
}

// ---- 注册表（X1.7） ----

// A desktop build may be newer than the production catalog. Bind local models
// to the bundled URL by object identity, never by an untrusted JSON property.
const bundledModels = new WeakSet<RegistryEntry>();
const withdrawalKey="traxis.catalog.withdrawn";
function validWithdrawals(value:unknown):value is string[] {
  return Array.isArray(value) && value.every(x=>typeof x==="string" && /^[a-z0-9-]{1,128}$/.test(x));
}
let withdrawn=new Set<string>();
try{
  const list:unknown=JSON.parse(localStorage.getItem(withdrawalKey)??"[]");
  if(validWithdrawals(list))withdrawn=new Set(list);
}catch{/* Storage is optional. */}
function allowedCatalog(data:ExtRegistry) {
  return {...data,extensions:data.extensions.filter(e=>!withdrawn.has(e.name))};
}
export async function fetchRegistry(url: string): Promise<ExtRegistry> {
  if(url===DEFAULT_REGISTRY_URL){
    try{
      const data=await readRegistry(url);
      if((!data.extensions.length&&!data.withdrawn?.length)||data.extensions.some(e=>!validOfficialEntry(e)))throw Error("Invalid catalog");
      if (data.withdrawn) {
        withdrawn=new Set(data.withdrawn);
        try{localStorage.setItem(withdrawalKey,JSON.stringify(data.withdrawn));}catch{/* Session only. */}
      }
      data.extensions=data.extensions.filter(e=>!withdrawn.has(e.name));
      const present=new Set(data.extensions.map(e=>e.name));
      const local = await readRegistry(BUNDLED_REGISTRY_URL).catch(()=>null);
      for (const entry of local?.extensions ?? []) {
        if (!entry.models || !validOfficialEntry(entry) || present.has(entry.name) || withdrawn.has(entry.name)) continue;
        bundledModels.add(entry);
        data.extensions.push(entry);
      }
      const changed=JSON.stringify(available)!==JSON.stringify(data.extensions);
      available=data.extensions;
      if(changed)notify("catalog");
      return data;
    }catch{
      const data=await readRegistry(BUNDLED_REGISTRY_URL);
      return {...allowedCatalog(data),bundled:true};
    }
  }
  const data=await readRegistry(url);
  return url===BUNDLED_REGISTRY_URL?allowedCatalog(data):data;
}
function validOfficialEntry(e:RegistryEntry){
  return /^[a-z0-9-]+$/.test(e.name)&&typeof e.version==="string"&&/^\d+\.\d+\.\d+$/.test(e.version)
    &&e.url==="extensions/"+e.name+"-"+e.version+".xvext"&&/^[a-f0-9]{64}$/.test(e.sha256??"");
}
async function readRegistry(url:string):Promise<ExtRegistry>{
  const resp = await fetch(url, { signal: AbortSignal.timeout(url===DEFAULT_REGISTRY_URL?4000:15000),
    credentials:"omit",cache:"no-store",redirect:"error" });
  if (!resp.ok) throw new Error(`取注册表失败：HTTP ${resp.status}（${url}）`);
  if (!resp.body) throw Error(t("ext.registryShape"));
  const data = JSON.parse(new TextDecoder().decode(await readBounded(resp.body, 2 * 1024 * 1024))) as Partial<ExtRegistry>;
  if (data.schema !== 1 || !Array.isArray(data.extensions)) throw new Error("这不是一份扩展注册表（要 { schema: 1, extensions: [...] }）");
  const bad = data.extensions.find((e) => typeof e?.name !== "string" || typeof e?.url !== "string");
  if (bad) throw new Error(`注册表条目缺 name / url：${JSON.stringify(bad).slice(0, 120)}`);
  if(new Set(data.extensions.map(e=>e.name)).size!==data.extensions.length)throw Error("Duplicate registry entry");
  for (const e of data.extensions) {
    if (e.signature !== undefined &&
        (typeof e.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(e.signature) ||
         typeof e.author !== "string" || !e.version || !/^[a-f0-9]{64}$/.test(e.sha256 ?? ""))) {
      throw Error("Invalid publisher signature entry");
    }
    if (e.models === undefined) continue;
    e.models = parseModelSpecs(e.models);
    if (!e.version || !e.sha256 || e.permissions?.length || !Number.isInteger(e.bytes) || e.bytes! <= 0 || e.bytes! > MODEL_PACK_LIMIT ||
        typeof e.license !== "string" || typeof e.author !== "string") throw Error("Invalid model catalog entry");
  }
  if(data.withdrawn!==undefined && !validWithdrawals(data.withdrawn))throw Error("Invalid withdrawn list");
  return {schema:1,extensions:data.extensions,withdrawn:data.withdrawn};
}

export async function fetchBytes(url: string, limit=MAX_EXTENSION_BYTES): Promise<Uint8Array> {
  const resp = await fetch(url, { signal: AbortSignal.timeout(60_000),credentials:"omit",redirect:"error" });
  if (!resp.ok) throw new Error(`下载失败：HTTP ${resp.status}（${url}）`);
  if (!resp.body || Number(resp.headers.get("Content-Length")) > limit) throw Error(t("ext.large"));
  return readBounded(resp.body, limit);
}

/** 从注册表装一个：条目带的 sha256 在这里核对；条目里的相对地址相对于注册表自己 */
export async function installFromRegistry(registryUrl: string, entry: RegistryEntry, restoreModelVersion=false): Promise<InstalledExt> {
  if (bundledModels.has(entry)) registryUrl=BUNDLED_REGISTRY_URL;
  if (isOfficial(registryUrl)&&withdrawn.has(entry.name))throw Error("Package withdrawn");
  if(isOfficial(registryUrl)&&!validOfficialEntry(entry))throw Error("Invalid package metadata");
  const bytes = await fetchBytes(new URL(entry.url, registryUrl).href, entry.models ? MODEL_PACK_LIMIT : MAX_EXTENSION_BYTES);
  if (entry.models && entry.bytes !== bytes.length) throw Error("Model package size mismatch");
  return installExt(bytes, { from: registryUrl, listing:entry, sha256: entry.sha256,
    expectedName:entry.name,expectedVersion:entry.version,requireModels:!!entry.models,restoreModelVersion,
    review:!isOfficial(registryUrl)||!entry.sha256,publisherListing:entry });
}

// ---- 布局依赖（X1.8） ----

/** 布局声明了、但没装（或被关掉、或版本对不上）的扩展 */
export function missingExtDependencies(deps: ExtDependency[] | undefined): ExtDependency[] {
  if (!deps?.length) return [];
  return deps.filter((d) => {
    const e = getActiveExt(d.name);
    return !e || (d.version && !satisfiesRange(e.manifest.version, d.version));
  });
}

/** 布局里用了哪些扩展面板（从面板类型名反查），没声明的依赖也补上 */
export function dependenciesOfLayout(layout: { inner?: { windows?: Record<string, unknown> } }): ExtDependency[] {
  const names = new Set<string>();
  for (const w of Object.values(layout.inner?.windows ?? {})) {
    const s = (w as { settings?: { extType?: unknown;mapBase?:unknown } }).settings;
    if(typeof s?.mapBase==="string"&&/^(google|amap|baidu|tianditu)$/.test(s.mapBase))names.add("traxis-map-"+s.mapBase);
    if (typeof s?.extType === "string") {
      const at = s.extType.indexOf("/");
      if (at > 0) names.add(s.extType.slice(0, at));
    }
  }
  return [...names].map((name) => ({ name }));
}

export async function installDependency(dep: ExtDependency, registryUrl: string): Promise<InstalledExt> {
  if (dep.url) return installExt(await fetchBytes(dep.url), { from: dep.url, sha256: dep.sha256,review:true,expectedName:dep.name });
  const reg = await fetchRegistry(registryUrl);
  const entry = reg.extensions.find((e) => e.name === dep.name && (!dep.version || !e.version || satisfiesRange(e.version, dep.version)));
  if (!entry) throw new Error(`注册表里没有 ${dep.name}${dep.version ? ` ${dep.version}` : ""}`);
  if (!entry.sha256) throw new Error(`注册表条目 ${dep.name} 没带 sha256，不装来路不明的包`);
  return installFromRegistry(reg.bundled?BUNDLED_REGISTRY_URL:registryUrl, entry);
}
