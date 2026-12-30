import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { lessons } from "./lessons.mjs";
import { projectExercise } from "./workshops.mjs";
import { checkTutorials, registry, searchSections, tutorialViewer } from "./pages.mjs";

test("exercise links support sibling apps, standalone previews and explicit desktop builds", () => {
  assert.equal(tutorialViewer({}, false), "/viewer/");
  assert.equal(tutorialViewer({}, true), "http://localhost:5183/");
  assert.equal(tutorialViewer({ TRAXIS_DESKTOP_DOCS: "1" }), null);
  assert.equal(tutorialViewer({ TRAXIS_DESKTOP_DOCS: "1", VITE_VIEWER_URL: "/app/" }), "/app/");
  const remote = "https://viewer.example/try/";
  assert.equal(tutorialViewer({ VITE_VIEWER_URL: remote }), remote);
  for (const value of ["//bad.example/", "/\\bad.example/", "javascript:alert(1)", "https://user:pw@host/",
    "/app/?pkg=private", "/app/#fragment", "https://", "/app/\" onclick=\"bad"]) {
    assert.throws(() => tutorialViewer({ VITE_VIEWER_URL: value }), /Invalid VITE_VIEWER_URL/);
  }
});

test("all registered panels and tools launch a localized sample exercise", () => {
  const pages = checkTutorials();
  const viewer = tutorialViewer();
  const {panels, languages} = registry;
  const get = path => pages.find(page => page.params.tutorial === path)?.content;
  assert.equal(pages.length, languages.length * (panels.length + 5));
  for (const lang of languages) {
    const prefix = lang === "en" ? "guide/" : lang + "/guide/";
    for (const panel of panels) {
      const markdown = get(prefix + "panels/" + panel.id);
      assert.ok(markdown.startsWith("# " + panel.title[lang] + "\n"));
      assert.ok(markdown.includes(lessons.get(panel.id).input));
      if (!viewer) {
        assert.ok(markdown.includes('class="learn-download" href="https://traxis.zeadix.com/' + lang + '/download/"'));
        assert.ok(!markdown.includes('class="learn-open"'));
        continue;
      }
      const href = markdown.match(/class="learn-open" href="([^"]+)"/)[1].replaceAll("&amp;", "&");
      assert.ok(href.startsWith(viewer + "?"));
      const {searchParams} = new URL(href, "https://example.invalid");
      assert.equal(searchParams.get("lang"), lang);
      assert.ok(!searchParams.has("pkg"));
      assert.ok(lessons.get(panel.id).sample);
      assert.equal(searchParams.get("panel"), panel.id);
      assert.equal(searchParams.get("sample"), lessons.get(panel.id).sample);
      assert.equal(searchParams.get("t"), String(lessons.get(panel.id).time));
      assert.ok(markdown.includes("#case-" + lessons.get(panel.id).sample));
    }
  }
});

test("search can index virtual tutorial routes and leaves other pages to VitePress", () => {
  const route = fileURLToPath(new URL("../../fr/guide/panels/wall.md", import.meta.url));
  assert.equal(searchSections(route, "<h1>Title</h1>"), undefined);
  assert.match(searchSections(route, "")[0].text, /cameras/);
});

test("reject incomplete, mistimed, misbound and missing tutorials and restore after failure", () => {
  const wall = lessons.get("wall");
  const mutate = (changes, pattern) => {
    try {
      if (changes) lessons.set("wall", { ...wall, ...changes });
      else lessons.delete("wall");
      assert.throws(() => checkTutorials(), pattern);
    } finally {
      lessons.set("wall", wall);
    }
  };
  mutate({ input: "" }, /Invalid lesson/);
  mutate({ related: "missing" }, /Invalid lesson/);
  mutate({ time: -1 }, /Invalid example/);
  mutate({ sample: "missing" }, /Invalid example/);
  mutate({ layout: 99 }, /Invalid layout/);
  mutate({ issue: "missing" }, /Missing zh text/);
  mutate(null, /Missing or duplicate panel/);
  assert.doesNotThrow(checkTutorials);
});

test("each gallery entry opens its own exercise with a concrete result in every locale", () => {
  assert.equal(lessons.get("audio").sample,"acoustics");
  assert.equal(lessons.get("compare").sample,"regression");
  for(const {params,content} of checkTutorials().filter(page=>page.params.tutorial.endsWith("guide/projects"))) {
    const lang=params.tutorial.startsWith("guide/")?"en":params.tutorial.split("/")[0];
    const sections=content.split("\n## ").slice(1);
    assert.equal(sections.length,registry.samples.length);
    for(const sample of registry.samples) {
      const section=sections.find(str=>str.startsWith(sample.title[lang]+" {#case-"+sample.id+"}"));
      assert.ok(section,sample.id);
      const task=projectExercise(sample.id,registry.languages.indexOf(lang),lessons);
      assert.ok(section.includes("**"),sample.id);
      assert.ok(section.includes(task.action)&&section.includes(task.result),sample.id);
      if(task.analysis)assert.ok(section.includes(task.analysis),sample.id);
      if(!tutorialViewer())continue;
      const entry=section.match(/class="learn-open" href="([^"]+)"/);
      const query=new URL(entry[1].replaceAll("&amp;","&"),"https://example.invalid").searchParams;
      assert.equal(query.get("sample"),sample.id);
      assert.equal(Number(query.get("t")),task.time);
      assert.equal(query.get("lang"),lang);
    }
  }
});

test("all eight launcher labs are discoverable from the localized toolchain tutorial", () => {
  const pages=checkTutorials().filter(page=>page.params.tutorial.endsWith("guide/toolchain"));
  assert.equal(pages.length,registry.languages.length);
  for(const {content} of pages) {
    for(const name of ["live","record","convert","share","cloud","layout","windows","plugins"])
      assert.ok(content.includes("{#lab-"+name+"}"));
    for(const task of ["live","record","convert","cloud"])
      assert.ok(content.includes("python3 scripts/practice.py "+task));
  }
});
