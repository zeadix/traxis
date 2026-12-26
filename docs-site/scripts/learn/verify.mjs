import { join } from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { checkTutorials, tutorialViewer } from "./pages.mjs";
import { languages } from "./text.mjs";

// Validate what Pages actually serves, including VitePress's locale links and
// subdirectory rewriting. A missing .paths module otherwise only logs a warning.
export function verifyTutorials({ outDir, site: { base } }) {
  const routes = checkTutorials();
  const checked = new Set();
  const viewer = tutorialViewer();
  for (const { params: { tutorial }, content } of routes) {
    const html = readFileSync(join(outDir, tutorial + ".html"), "utf8");
    const lang = tutorial.startsWith("guide/") ? "en" : tutorial.split("/")[0];
    const nav = html.match(/<a [^>]*\bVPNavBarMenuLink\b[^>]*>/g);
    if (!nav?.some(tag => tag.includes('href="https://traxis.zeadix.com/' + lang + '/"')))
      throw Error("Missing localized website link in " + tutorial);
    for (const [,launch] of content.matchAll(/class="learn-open" href="([^"]+)"/g)) {
      if (!launch.startsWith(viewer + "?") || !html.includes(launch)) throw Error("Missing viewer URL in " + tutorial);
      const query = new URL(launch.replaceAll("&amp;", "&"), "https://traxis.invalid").searchParams;
      const panel = tutorial.split("/panels/")[1];
      if (query.get("lang") !== lang || (panel && query.has("sample") && query.get("panel") !== panel))
        throw Error("Wrong exercise in " + tutorial);
    }
    for (const [,path] of html.matchAll(/(?:href|src)="(\/[^"?#]*)/g)) {
      if (path === viewer || checked.has(path)) continue;
      const target = path.slice(base.length);
      if (!path.startsWith(base) || !existsSync(join(outDir, target, path.endsWith("/") ? "index.html" : ""))) {
        throw Error("Broken tutorial link " + path + " in " + tutorial);
      }
      checked.add(path);
    }
  }
  const chunks = join(outDir, "assets", "chunks");
  const files = readdirSync(chunks);
  for (const language of Object.keys(languages)) {
    const prefix = "@localSearchIndex" + (language === "en" ? "root" : language) + ".";
    const file = files.find(name => name.startsWith(prefix));
    if (!file || !readFileSync(join(chunks, file), "utf8").includes("/guide/panels/scene3d.html"))
      throw Error("Tutorials missing from local search for " + language);
  }
  console.log(`OK ${routes.length} tutorial pages, ${checked.size} local links and five search indexes`);
}
