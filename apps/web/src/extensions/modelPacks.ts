import type { ModelSpec } from "../models/types";
import { getLocale, t } from "../i18n";
import words from "./modelPackText.json";
import {
  BUNDLED_REGISTRY_URL, DEFAULT_REGISTRY_URL, enabledExts, extVersion, fetchRegistry, getExt,
  installFromRegistry, setExtDisabled, subscribeExt, type ExtRegistry,
} from "./manager";

export const subscribeModels = subscribeExt;

export function modelName(spec:ModelSpec) {
  const lang=getLocale();
  if (lang==="zh") return spec.zh;
  const names:Record<string,string[]>=words.names;
  const index=["de","fr","ja"].indexOf(lang);
  return index>=0 && Object.hasOwn(names,spec.id) ? names[spec.id][index] : spec.name;
}

let cachedVersion = -1;
let installed: ModelSpec[] = [];
/** Geometry is generated only by the renderer for the selected model. */
export function installedModels(): ModelSpec[] {
  if (extVersion() !== cachedVersion) {
    installed = enabledExts().flatMap(ext => [ext,...ext.modelHistory??[]].flatMap(({manifest:m, packageBytes}) =>
      (m.contributes.models ?? []).map(model => ({
        ...model, pack:m.name, version:m.version, bytes:packageBytes, author:m.author, license:m.license,
      }))));
    cachedVersion = extVersion();
  }
  return installed;
}

let pending: Promise<ExtRegistry> | undefined;
function catalog() {
  return pending ??= fetchRegistry(DEFAULT_REGISTRY_URL).finally(() => { pending = undefined; });
}
export async function listModelPacks(): Promise<{name:string;version:string;models:ModelSpec[]}[]> {
  const data = await catalog();
  return data.extensions.flatMap(entry => {
    const {name,version,models,bytes,author,license} = entry;
    if (!models || !version) return [];
    return [{ name, version, models:models.map(model=>({...model,pack:name,version,bytes,author,license})) }];
  });
}

const installations = new Map<string,Promise<void>>();
export function installModelPack(name:string, version?:string):Promise<void> {
  const key = JSON.stringify([name, version]);
  const active = installations.get(key);
  if (active) return active;
  const request = install(name,version).finally(()=>installations.delete(key));
  installations.set(key,request);
  return request;
}
async function install(name:string, version?:string) {
  const old = getExt(name);
  const present = old?.manifest.contributes.models && version &&
    [old,...old.modelHistory??[]].some(r=>r.manifest.version===version);
  if (!present) {
    const data = await catalog();
    const find = (catalog:ExtRegistry)=>catalog.extensions.find(e => e.name===name && e.models && (!version || version===e.version));
    let entry = find(data);
    let registryUrl = data.bundled ? BUNDLED_REGISTRY_URL : DEFAULT_REGISTRY_URL;
    if (!entry && version && !data.bundled) {
      registryUrl = BUNDLED_REGISTRY_URL;
      entry = find(await fetchRegistry(registryUrl));
    }
    if (!entry) throw Error(t("ext.registryMissing",{name,version:version ?? ""}));
    if (!old?.manifest.contributes.models || old.sha256!==entry.sha256 || old.manifest.version!==entry.version) {
      await installFromRegistry(registryUrl,entry,!!version);
    }
  }
  if (getExt(name)?.disabled) {
    await setExtDisabled(name,false);
    if (getExt(name)?.disabled) throw Error(t("ext.blocked"));
  }
}
