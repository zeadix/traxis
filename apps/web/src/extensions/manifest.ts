/**
 * 扩展包清单（X1.1）：`.xvext` 是一个 zip，根下必须有 `manifest.json`。
 *
 * 这里只有类型与校验，不碰 DOM / 网络 / wasm，页面、CLI 的夹具、测试都能引。
 * 字段的完整说明在文档站的扩展开发一页（docs-site 的 extensions）。
 */

import { t } from "../i18n.ts";
import {parseContributions,type Contributions} from "./contributions.ts";
import {parseModelSpecs} from "./modelManifest.ts";
import type { ModelSpec } from "../models/types";
/**
 * 可连的地址的语法（与 CLI 的 `crates/xv-cli/src/ext.rs` 里 is_csp_source 是同一条规则，改一边要改另一边）：
 * `scheme:`、`scheme://host[:port][/path]`；主机名以点分段，最左一段可以是 `*`（`https://*.example.com`）。
 * 引号、空白、分号、逗号、尖括号、花括号、方括号、反斜杠一律不许——这些能拼出别的策略指令。不支持 IPv6 字面量。
 */
const CSP_SOURCE = /^[a-z][a-z0-9+.-]*:(?:\/\/(?:\*|[a-z0-9-]+)(?:\.[a-z0-9-]+)*(?::(?:\d+|\*))?(?:\/[^\s'"`;,<>\\"{}[\]]*)?)?$/i;


/** 能力。清单的 `permissions` 里没写的，运行时调不了（宿主直接拒绝并记一条）。 */
export type ExtPermission = "data:read" | "playback:control" | "layout:read" | "network" | "storage";

export const EXT_PERMISSIONS: readonly ExtPermission[] = ["data:read", "playback:control", "layout:read", "network", "storage"];

export interface ExtPanelContribution {
  /** 面板类型，在扩展内唯一；完整类型名是 `<扩展名>/<type>` */
  type: string;
  category?:string;
  icon?:string;
  title: string;
  /** 菜单里的一句话说明（可选） */
  description?: string;
}

export interface ExtLayerContribution {
  /** 图层名（同名覆盖） */
  name: string;
  title?: string;
}

export interface ExtTransformContribution {
  name: string;
  /** 话题匹配：前缀，或 `*` 全部 */
  topicPattern: string;
}

export interface ExtDataSourceContribution {
  /** 数据源种类标识（地址栏里 `<id>:<...>` 的那一段） */
  id: string;
  title: string;
  /** 能接的地址形式（给人看的提示，如 `ulog:<路径>`） */
  schemes?: string[];
}

export interface ExtThemeContribution {
  /** 皮肤标识，落到 <html data-skin>；要小写、只含字母数字与连字符 */
  id: string;
  title: string;
  /** 设计令牌（CSS 变量名 → 值），如 { "--accent": "#ff8800" } */
  tokens: Record<string, string>;
  light?: Record<string,string>;
  dark?: Record<string,string>;
}

export interface ExtContributes extends Contributions {
  models?: ModelSpec[];
  panels?: ExtPanelContribution[];
  layers?: ExtLayerContribution[];
  transforms?: ExtTransformContribution[];
  dataSources?: ExtDataSourceContribution[];
  themes?: ExtThemeContribution[];
  /** 数据源扩展可连的地址（CSP 来源写法；要有 network 能力）——清单顶层字段，这里镜像给「扩展」视图 */
  hosts?: string[];
}

export interface ExtManifest {
  /** 扩展名：小写字母数字与连字符（`my-ext`），也是安装目录名 */
  name: string;
  /** 语义化版本 */
  version: string;
  /** Required API target. A permissive older range does not opt a package into v3. */
  engines: string;
  displayName?: string;
  description?: string;
  author?: string;
  license?: string;
  homepage?: string;
  /** 入口脚本（包内相对路径），必须是 ES module；清单里没写时校验会补上 `main.js` */
  entry: string;
  permissions: ExtPermission[];
  dependencies?: PackageDependency[];
  /**
   * 有 network 能力时可连的地址（内容安全策略 connect-src 的来源写法，如 `https://api.example.com`、
   * `wss://robot.local:9001`、`https://*.example.com`）。不写 = 哪儿都不许连
   */
  hosts?: string[];
  contributes: ExtContributes;
}

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const TOKEN_RE = /^--[a-z0-9][a-z0-9-]*$/;

export interface PackageDependency {
  name: string;
  version: string;
}

function validToken(k:string,v:unknown):v is string {
  return TOKEN_RE.test(k)&&k.startsWith("--xv-")&&typeof v==="string"&&v.length<=180&&
    /^[a-z\d#%()., +_-]+$/i.test(v)&&!/(url|image|paint|attr|element|expression)\s*\(/i.test(v);
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

function parsePackageDependencies(value: unknown, owner?: string): PackageDependency[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 16) throw Error("Invalid package dependencies");
  const seen = new Set<string>();
  return value.map((entry: unknown) => {
    if (!isRecord(entry) || Object.keys(entry).length !== 2) throw Error("Invalid package dependency");
    const { name, version } = entry;
    if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(name) || name === owner || seen.has(name) ||
        typeof version !== "string" || !/^(?:>=|\^|~)?(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/.test(version)) {
      throw Error("Invalid package dependency");
    }
    seen.add(name);
    return { name, version };
  });
}

function list(v: unknown, what: string, errors: string[]): Record<string, unknown>[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => !isRecord(x))) {
    errors.push(t("ext.badList", { what }));
    return [];
  }
  return v as Record<string, unknown>[];
}

/**
 * 校验一份清单对象。通过则返回补了缺省值的清单，否则抛 Error（message 里逐条列出问题）。
 * 忽略未知贡献，前向兼容。只传递已校验的字段。
 */
export function parseExtManifest(raw: unknown): ExtManifest {
  const errors: string[] = [];
  if (!isRecord(raw)) throw new Error("manifest.json 不是一个对象");
  const name = str(raw.name);
  if (!name) errors.push(t("ext.missName"));
  else if (!NAME_RE.test(name)) errors.push(t("ext.badName", { name }));
  const version = str(raw.version);
  if (!version) errors.push(t("ext.missVersion"));
  else if (!VERSION_RE.test(version)) errors.push(t("ext.badVersion", { version }));
  const engines = raw.engines;
  if (typeof engines !== "string" || !["3.0.0", ">=3.0.0", "^3.0.0", "~3.0.0"].includes(engines)) {
    errors.push(t("ext.badEngines"));
  }

  const permissions: ExtPermission[] = [];
  if (raw.permissions !== undefined) {
    if (!Array.isArray(raw.permissions)) errors.push(t("ext.badPermissions"));
    else {
      for (const p of raw.permissions) {
        if (typeof p !== "string" || !(EXT_PERMISSIONS as readonly string[]).includes(p)) errors.push(t("ext.unknownPermission", { p: String(p) }));
        else if (!permissions.includes(p as ExtPermission)) permissions.push(p as ExtPermission);
      }
    }
  }

  // 可连的地址只接受内容安全策略的来源写法：不许引号、空白、分号、逗号（这些能拼出别的指令）
  const hosts: string[] = [];
  if (raw.hosts !== undefined) {
    if (!Array.isArray(raw.hosts) || raw.hosts.some((h) => typeof h !== "string")) errors.push(t("ext.badHosts"));
    else {
      for (const h of raw.hosts as string[]) {
        if (!CSP_SOURCE.test(h)) errors.push(t("ext.badHost", { host: h }));
        else if (!hosts.includes(h)) hosts.push(h);
      }
    }
  }
  if (hosts.length > 0 && !permissions.includes("network")) errors.push(t("ext.hostsWithoutNetwork"));

  const c = raw.contributes === undefined ? {} : raw.contributes;
  if (!isRecord(c)) {
    errors.push(t("ext.badContributes"));
  }
  const contributes: ExtContributes = {};
  if (isRecord(c)) {
    const panelTypes = new Set<string>();
    for (const p of list(c.panels, "contributes.panels", errors)) {
      const type = str(p.type);
      const title = str(p.title);
      if (!type || !ID_RE.test(type)) errors.push(t("ext.badPanelType", { type: String(p.type) }));
      else if (panelTypes.has(type)) errors.push(t("ext.dupPanelType", { type }));
      else panelTypes.add(type);
      if (!title) errors.push(t("ext.panelNoTitle", { type: type ?? "?" }));
      if (str(p.description) !== undefined || title) {
        contributes.panels ??= [];
        if (type && title) contributes.panels.push({ type, title, icon:str(p.icon),category:str(p.category), description: str(p.description) });
      }
    }
    const layerNames = new Set<string>();
    for (const l of list(c.layers, "contributes.layers", errors)) {
      const n = str(l.name);
      if (!n || !ID_RE.test(n)) errors.push(t("ext.badLayerName", { name: String(l.name) }));
      else if (layerNames.has(n)) errors.push(t("ext.dupLayerName", { name: n }));
      else {
        layerNames.add(n);
        contributes.layers ??= [];
        contributes.layers.push({ name: n, title: str(l.title) });
      }
    }
    for (const tr of list(c.transforms, "contributes.transforms", errors)) {
      const n = str(tr.name);
      const pattern = str(tr.topicPattern) ?? "*";
      if (!n) errors.push(t("ext.transformNoName"));
      else {
        contributes.transforms ??= [];
        contributes.transforms.push({ name: n, topicPattern: pattern });
      }
    }
    const dsIds = new Set<string>();
    for (const d of list(c.dataSources, "contributes.dataSources", errors)) {
      const id = str(d.id);
      const title = str(d.title);
      if (!id || !ID_RE.test(id)) errors.push(t("ext.badSourceId", { id: String(d.id) }));
      else if (dsIds.has(id)) errors.push(t("ext.dupSourceId", { id }));
      else if (title) {
        dsIds.add(id);
        const schemes = Array.isArray(d.schemes) ? d.schemes.filter((s): s is string => typeof s === "string") : undefined;
        contributes.dataSources ??= [];
        contributes.dataSources.push({ id, title, schemes });
      }
    }
    Object.assign(contributes,parseContributions(c,[...panelTypes],[...dsIds]));
    const transforms = new Set<string>();
    for (const name of [...(contributes.transforms ?? []).map(r => r.name), ...(contributes.decoders ?? []).map(r => r.id)]) {
      if (transforms.has(name)) throw Error("Duplicate transform " + name);
      transforms.add(name);
    }
    const themeIds = new Set<string>();
    for (const th of list(c.themes, "contributes.themes", errors)) {
      const id = str(th.id);
      const title = str(th.title);
      if (!id || !ID_RE.test(id)) errors.push(t("ext.badThemeId", { id: String(th.id) }));
      else if (themeIds.has(id)) errors.push(t("ext.dupThemeId", { id }));
      else if (title) {
        if (!isRecord(th.tokens)) errors.push(t("ext.themeNoTokens", { id }));
        else {
          const tokens: Record<string, string> = {};
          for (const [k, v] of Object.entries(th.tokens)) {
            if (!validToken(k,v)) errors.push(t("ext.badThemeToken", { id, token: k }));
            else tokens[k] = v;
          }
          themeIds.add(id);
          contributes.themes ??= [];
          const variants:Pick<ExtThemeContribution,"light"|"dark">={};
          for(const mode of ["light","dark"] as const){
            const values=th[mode];
            if(values===undefined)continue;
            if(!isRecord(values)||Object.entries(values).some(([k,v])=>!validToken(k,v)))throw Error("theme."+mode);
            variants[mode]=values as Record<string,string>;
          }
          contributes.themes.push({ id, title, tokens,...variants });
        }
      }
    }
  }
  const dependencies = parsePackageDependencies(raw.dependencies, name);
  const models = isRecord(c) && c.models !== undefined;
  if (models) {
    if (Object.keys(c).length !== 1 || permissions.length || hosts.length || dependencies?.length ||
        (raw.entry !== undefined && raw.entry !== "")) throw Error("Models must be isolated, script-free resource packs");
    contributes.models = parseModelSpecs(c.models);
  } else if (name?.startsWith("traxis-model-")) {
    throw Error("Missing model resources");
  }
  const entry = models ? "" : str(raw.entry) ?? "main.js";
  if (!models && (entry.startsWith("/") || entry.includes("..") || !/\.m?js$/.test(entry))) errors.push(t("ext.badEntry", { entry }));

  if (errors.length) throw new Error(`扩展清单不合法：\n  - ${errors.join("\n  - ")}`);
  return {
    name: name!,
    version: version!,
    engines: engines as string,
    displayName: str(raw.displayName) ?? name!,
    description: str(raw.description),
    author: str(raw.author),
    license: str(raw.license),
    homepage: str(raw.homepage),
    entry,
    permissions,
    dependencies,
    hosts,
    contributes,
  };
}

/** 布局里写明依赖的扩展（X1.8）：`{ name, version?, url?, sha256? }` */
export interface ExtDependency {
  name: string;
  /** 可接受的版本范围；缺省不限 */
  version?: string;
  /** 没装时的下载地址（缺省去当前用的扩展索引里找） */
  url?: string;
  /** 下载后核对（sha256，十六进制） */
  sha256?: string;
}

/** 完整类型名 `<扩展名>/<type>` 拆开；不是扩展面板返回 null */
export function splitExtType(extType: string): { ext: string; type: string } | null {
  const at = extType.indexOf("/");
  if (at <= 0 || at === extType.length - 1) return null;
  return { ext: extType.slice(0, at), type: extType.slice(at + 1) };
}

/** 语义化版本的粗略比较：`a op b`（只看数字段；预发布标记当更小）。够布局依赖的 `>=x.y.z` 用。 */
export function cmpSemver(a: string, b: string): number {
  const parts = (v: string) => {
    const core = v.split(/[+-]/, 1)[0];
    return { n: core.split(".").map((x) => Number(x) || 0), pre: /^[0-9.]+-.+/.test(v) };
  };
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) {
    const d = (pa.n[i] ?? 0) - (pb.n[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  // 同为 x.y.z 时带预发布标记的更小
  if (pa.pre !== pb.pre) return pa.pre ? -1 : 1;
  return 0;
}

const segs = (v: string) => v.split(/[+-]/, 1)[0].split(".").map((x) => Number(x) || 0);
const samePrefix = (a: string, b: string, n: number) => {
  const [pa, pb] = [segs(a), segs(b)];
  for (let i = 0; i < n; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return false;
  return true;
};

/**
 * 版本范围是否满足：支持 `>=x.y.z`、`^x.y.z`、`~x.y.z`、`x.y.z`、`*`，可用 `||` 并列。
 * 没有实现完整的 npm range 语法——扩展的 布局里的依赖声明用这几个够了，别的写法按精确匹配处理。
 */
export function satisfiesRange(version: string, range: string | undefined): boolean {
  if (!range || range === "*" || range.trim() === "") return true;
  return range.split("||").some((part) => {
    const r = part.trim();
    if (r.startsWith(">=")) return cmpSemver(version, r.slice(2).trim()) >= 0;
    if (r.startsWith("^")) {
      const base = r.slice(1).trim();
      const [x, y] = segs(base);
      const fixed = x ? 1 : y ? 2 : 3;
      return cmpSemver(version, base) >= 0 && samePrefix(version, base, fixed);
    }
    if (r.startsWith("~")) {
      const base = r.slice(1).trim();
      return cmpSemver(version, base) >= 0 && samePrefix(version, base, 2);
    }
    return cmpSemver(version, r) === 0;
  });
}

// The registry preview and the installed archive must describe the same
// access. This checks consistency, it does not authenticate the publisher.
export function matchesListing(manifest: ExtManifest, listing: {author?:string; permissions?:string[]}) {
  if (listing.author !== undefined && listing.author !== manifest.author) return false;
  const requested = listing.permissions;
  return requested === undefined || (Array.isArray(requested) &&
    requested.length === manifest.permissions.length &&
    new Set(requested).size === requested.length &&
    manifest.permissions.every(p => requested.includes(p)));
}
