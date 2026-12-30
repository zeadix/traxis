/** Tutorial links always start from a public catalog entry. A private package
 * or a legacy shared layout has its own opening semantics and takes priority. */
export interface TutorialRequest {
  panel: string | null;
  layout: string | null;
}

export function tutorialRequest(params: URLSearchParams): TutorialRequest | undefined {
  if (!params.get("sample")?.trim() || params.get("pkg")?.trim()) return;
  const layout = params.get("layout") || null;
  const panel = params.get("panel");
  if (layout && !/^(demo|project|template):/.test(layout)) return;
  if (!layout && panel === null) return;
  // Match both values against the loaded sample's built-in catalog later.
  // Even an unsupported tutorial should be a preview, never an autosave edit.
  return { panel, layout };
}

export function guideLocale(locale?: string) {
  return locale && ["zh", "de", "fr", "ja"].includes(locale) ? locale : "en";
}

interface GuideHost {
  location: Pick<Location, "hostname" | "protocol" | "origin" | "pathname">;
  configured?: string;
  development?: boolean;
}

const official = "https://traxis.zeadix.com/docs/";
const loopback = (name: string) => ["localhost", "127.0.0.1", "[::1]"].includes(name);

export function guideBase(host?: GuideHost) {
  if (!host) return official; // Native shell and its clipboard fallback
  const { location, configured, development } = host;
  if (!["http:", "https:"].includes(location.protocol)) return official;
  if (configured?.trim()) {
    try {
      const url = new URL(configured, location.origin);
      const safe = url.protocol === "https:" || (url.protocol === "http:" &&
        (url.origin === location.origin || loopback(url.hostname)));
      if (safe && !url.username && !url.password) {
        if (!url.pathname.endsWith("/")) url.pathname += "/";
        return url;
      }
    } catch { /* Invalid build option. Use the usual deployment path. */ }
  }
  if (/^\/(?:app|viewer)(?:\/|$)/.test(location.pathname)) return new URL("/docs/", location.origin);
  return development && loopback(location.hostname) ? "http://localhost:5193/" : official;
}

export function panelGuideUrl(id: string, locale: string, version: string, host?: GuideHost) {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)) return;
  const lang = guideLocale(locale);
  const prefix = lang === "en" ? "" : lang + "/";
  const url = new URL(prefix + "guide/panels/" + id + ".html", guideBase(host));
  url.searchParams.set("v", version);
  return url.href;
}
