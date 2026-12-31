import { existsSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { lessons } from "./lessons.mjs";
import { languages, paths, prefix, text, translator } from "./text.mjs";
import { courses } from "./courses.mjs";
import { drivingNotes } from "./driving.mjs";

// Both the site and the tutorials use the viewer's exported registry. The
// standalone software checkout never needs the separately published website.
export const registry = JSON.parse(readFileSync(new URL("../../../apps/web/portal/catalog.json", import.meta.url), "utf8"));
const byId = list => Object.fromEntries(list.map(entry => [entry.id, entry]));
const panels = byId(registry.panels);
const samples = byId(registry.samples);
const layouts = byId(registry.layouts);
const groups = [...new Set(registry.panels.map(panel => panel.group))];
const escape = value => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const getLayout = ({sample, layout}) => layout !== null ? `demo:${sample}:${layout}` : layouts["project:" + sample]?.id;
const asset = name => new URL("../../public/learn/" + name + ".webp", import.meta.url);
const langCodes = Object.keys(languages);

// The viewer lives beside the docs, so its URL must never inherit XV_DOCS_BASE.
export function tutorialViewer(env = process.env, dev = process.argv.includes("dev")) {
  const target = env.VITE_VIEWER_URL;
  if (!target) {
    if (env.TRAXIS_DESKTOP_DOCS === "1") return null;
    return dev ? "http://localhost:5183/" : "/viewer/";
  }
  const url = URL.parse(target, "https://traxis.invalid");
  if (!url || url.username || url.password || !/^(?:\/(?!\/)|https?:\/\/(?!\/))/.test(target) ||
      /[\\?#\s"'<>]/.test(target)) throw Error("Invalid VITE_VIEWER_URL");
  return target;
}

function renderer(lang, viewer) {
  const i = langCodes.indexOf(lang);
  const t = text(lang);
  const base = "/" + prefix(lang) + "guide/";
  const link = (route, title = t[route]) => `[${title}](${base}${route})`;
  const panelLink = id => link("panels/" + id, panels[id].title[lang]);
  const row = items => items.join(" · ");
  const chain = ids => ids.split(" ").map(panelLink).join(" → ");
  const page = (route, title, ...blocks) => ({
    params: { tutorial: prefix(lang) + "guide/" + route },
    content: [
      `# ${title}`,
      ...blocks,
      "---",
      row(langCodes.map(code => code === lang ? languages[code] : `[${languages[code]}](/${prefix(code)}guide/${route})`)),
    ].filter(Boolean).join("\n\n") + "\n",
  });
  const screenshot = (id, title = samples[id]?.title[lang]) => {
    if (!id || !existsSync(asset(id))) return "";
    return `![${t.preview} · ${title}](/learn/${id}.webp)`;
  };
  function open(id, lesson = lessons.get(id)) {
    if (!viewer) {
      const title = ["下载桌面端","Download desktop app","Desktop-App herunterladen","Télécharger l’application","デスクトップ版をダウンロード"][i];
      const sample = lesson?.sample ? " · " + samples[lesson.sample].title[lang] + " · " + lesson.time + " s" : "";
      return `<a class="learn-download" href="https://traxis.zeadix.com/${lang}/download/">${escape(title)} ↗</a>${escape(sample)}`;
    }
    const query = new URLSearchParams({lang});
    if (lesson?.sample) {
      query.set("sample", lesson.sample);
      query.set("t", String(lesson.time));
      if (id) query.set("panel", id);
      const layout = getLayout(lesson);
      if (layout) query.set("layout", layout);
    }
    const label = lesson?.sample ? t.start + " · " + samples[lesson.sample].title[lang] + " · " + lesson.time + " s" : t.viewer;
    return `<a class="learn-open" href="${escape(viewer + "?" + query)}" target="_blank" rel="noopener">${escape(label)} ↗</a>`;
  }

  function panelPage(panel) {
    const {id, group, title, tool, demo} = panel;
    const lesson = lessons.get(id);
    const {input, translations, issue, sample, related} = lesson;
    const [action, check] = translations[i];
    const layout = layouts[getLayout(lesson)];
    const source = samples[sample];
    const [notesTitle,...notes] = drivingNotes(id,translator(lang),t);
    const kind = demo ? "demo" : tool ? "tool" : "panel";
    const meta = row([link("learn"), registry.groups[group][lang], t[kind], "`" + id + "`"]);
    return page("panels/" + id, title[lang],
      meta,
      open(id),
      source ? layout?.title[lang] : t.own,
      source && !source.local ? t.online : "",
      "## " + t.input,
      "`" + input + "`",
      t[kind + "Open"],
      "## " + t.steps,
      action,
      "**" + t.goal + "**  \n" + check,
      screenshot(sample),
      ...(notesTitle ? ["## " + notesTitle,...notes] : []),
      "::: tip " + t.problem + "\n" + t.errors[issue] + "\n:::",
      "## " + t.related,
      row(related.split(" ").map(panelLink)),
      notesTitle && id !== "driveFunctions" && link("panels/driveFunctions#mapping", t.mapping),
      row([link("projects#case-"+sample,t.projects), link("learn")]),
    );
  }
  function index() {
    const tr = translator(lang);
    const {samples, panels, layouts} = registry;
    return page("learn", t.learn, t.intro,
      row([
        "traxis " + registry.version,
        link("projects", samples.length + tr(" 个示例| examples| Beispiele| exemples| 件のサンプル")),
        panels.length + tr(" 个面板与工具| panels and tools| Panels und Werkzeuge| panneaux et outils| 件のパネルとツール"),
        layouts.length + tr(" 套布局| layouts| Layouts| dispositions| 種類のレイアウト"),
      ]),
      row([link("basics#instruments", t.instruments), panelLink("driveParking"), panelLink("driveEvents"), link("panels/driveFunctions#mapping",t.mapping)]),
      link("toolchain", tr("从一次录制到一份复盘报告|From capture to a review report|Von der Aufnahme zum Prüfbericht|De la capture au rapport d’analyse|収録から検証レポートまで")),
      '<div class="learn-tracks">', paths.slice(1).map(id => link(id)).join(" "), "</div>",
      open("wall"), screenshot("fusion"),
      ...groups.flatMap(group => [
        "## " + registry.groups[group][lang],
        '<div class="learn-grid">',
        registry.panels.filter(panel => panel.group === group).map(({id, tool, demo}) =>
          "- " + panelLink(id) + (demo ? " · " + t.demo : tool ? " · " + t.tool : "") +
          "  \n  " + lessons.get(id).translations[i][0]).join("\n"),
        "</div>",
      ]));
  }
  const special = courses({lang, t, tr: translator(lang), link, panelLink, chain, open, screenshot, samples, page, lessons, i});
  return [index(), ...special, ...registry.panels.map(panelPage)];
}

export function checkTutorials() {
  const {panels: entries} = registry;
  if (entries.length !== lessons.size || Object.keys(panels).length !== entries.length) throw Error("Missing or duplicate panel");
  for (const {id, title, group, demo} of entries) {
    const lesson = lessons.get(id);
    if (!lesson || !lesson.input || lesson.related.split(" ").some(ref => !panels[ref] || ref === id)) throw Error("Invalid lesson " + id);
    const {sample, time, layout, issue} = lesson;
    const source = samples[sample];
    if ((sample && (!source || !Number.isFinite(time) || time < 0 || time > source.duration || !existsSync(asset(sample)))) || (demo && !demo.includes(sample)))
      throw Error("Invalid example for " + id);
    if (layout !== null && !Object.values(layouts[getLayout(lesson)]?.types ?? {}).includes(id)) throw Error("Invalid layout for " + id);
    for (const lang of langCodes) {
      if (!title[lang] || (sample && !source.title[lang]) || !registry.groups[group]?.[lang] || !text(lang).errors[issue])
        throw Error(`Missing ${lang} text for ${id}`);
    }
  }
  const viewer = tutorialViewer();
  const result = langCodes.flatMap(lang => renderer(lang, viewer));
  const routes = new Set(result.map(page => page.params.tutorial));
  if (routes.size !== (lessons.size + paths.length) * langCodes.length) throw Error("Missing or duplicate tutorial page");
  for (const {params: {tutorial}, content} of result) {
    if (/undefined|\[object Object\]/.test(content) || !content.includes("## ")) throw Error("Invalid page " + tutorial);
    for (const [,path] of content.matchAll(/\]\(\/((?:\w+\/)?guide\/(?:learn|basics|toolchain|extend|projects|panels\/[\w-]+))\)/g)) {
      if (!routes.has(path)) throw Error("Missing " + path + " in " + tutorial);
    }
  }
  return result;
}

// VitePress local search reads Markdown files directly. Dynamic routes have
// no physical .md file, so use the same in-memory text as the page renderer.
// Return undefined for ordinary pages to keep the default heading splitter.
let searchIndex;
const docsRoot = fileURLToPath(new URL("../../", import.meta.url));
export function searchSections(file, html) {
  if (html) return;
  searchIndex ??= new Map(checkTutorials().map(({params, content}) => {
    const [heading, ...body] = content.split("\n");
    const title = heading.slice(2);
    const text = body.join(" ").replace(/<[^>]+>|\]\([^)]+\)|[#*`\[]/g, " ").replace(/\s+/g, " ");
    return [params.tutorial + ".md", [{ titles: [title], text }]];
  }));
  return searchIndex.get(relative(docsRoot, file).split(sep).join("/"));
}
