export type ProjectSource = {
  name: string;
  location: string;
  kind: "file" | "directory" | "path" | "sample" | "address";
};

/** Header, tooltip and copy action share a display address. Never use it for requests. */
export function displayAddress(raw: string, base?: string): string {
  const value = raw.trim();
  if (!value || /^(?:mem|local|data|blob|javascript):/i.test(value)) return "";
  try {
    const url = new URL(value, base);
    url.username = url.password = url.search = url.hash = "";
    if (!url.host && url.protocol !== "file:") return "";
    // Preserve the compact ws://host:port form that was entered.
    return url.pathname === "/" && !value.split(/[?#]/, 1)[0].endsWith("/") ? url.href.replace(/\/$/, "") : url.href;
  } catch {
    return "";
  }
}

function pathParts(path: string) {
  const clean = path.replace(/[\\/]+$/, "");
  const index = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  const root = index === 0 || (index === 2 && clean[1] === ":");
  const parent = root ? clean.slice(0, index + 1) : clean.slice(0, Math.max(0, index));
  return {name:clean.slice(index + 1), location:parent};
}

function decoded(name: string) {
  try { return decodeURIComponent(name); } catch { return name; }
}

/** Browser File handles expose at most a relative directory. Desktop paths are literal. */
export function projectSource(raw: string, options: {
  file?: Pick<File, "name" | "webkitRelativePath">;
  sample?: string;
  webBase?: string;
} = {}): ProjectSource | undefined {
  const {file, sample, webBase} = options;
  if (file) return {name:file.name, location:pathParts(file.webkitRelativePath || "").location, kind:"file"};
  if (!raw || /^(?:mem|data|blob|javascript):/i.test(raw)) return;
  if (raw.startsWith("local:")) return {name:raw.slice(6), location:"", kind:"directory"};
  if (sample && raw.startsWith("/") && !raw.startsWith("//")) {
    return {name:sample, location:raw.split(/[?#]/, 1)[0], kind:"sample"};
  }
  if (/^[a-z]:[\\/]|^\\\\/i.test(raw) || (!webBase && !/^[a-z][\w+.-]*:/i.test(raw))) {
    return {...pathParts(raw), kind:"path"};
  }
  const location = displayAddress(raw, webBase);
  if (!location) {
    // Extension data sources may use opaque identifiers, without a host.
    const scheme = /^([a-z][\w+.-]*):/i.exec(raw)?.[1];
    return scheme ? {name:scheme, location:"", kind:"address"} : undefined;
  }
  const url = new URL(location);
  const name = sample || decoded(pathParts(url.pathname).name) || url.host;
  return {name, location, kind:"address"};
}
