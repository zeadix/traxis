import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { lessons } from "./lessons.mjs";
import { checkTutorials, registry, searchSections } from "./pages.mjs";

test("all registered panels and tools have a localized exercise or a bring-your-own-data route", () => {
  const pages = checkTutorials();
  const {panels, languages} = registry;
  const get = path => pages.find(page => page.params.tutorial === path)?.content;
  assert.equal(pages.length, languages.length * (panels.length + 5));
  for (const lang of languages) {
    const prefix = lang === "en" ? "guide/" : lang + "/guide/";
    for (const panel of panels) {
      const markdown = get(prefix + "panels/" + panel.id);
      assert.ok(markdown.startsWith("# " + panel.title[lang] + "\n"));
      assert.ok(markdown.includes(lessons.get(panel.id).input));
      const href = markdown.match(/class="learn-open" href="([^"]+)"/)[1].replaceAll("&amp;", "&");
      const {searchParams} = new URL(href, "https://example.invalid");
      assert.equal(searchParams.get("lang"), lang);
      assert.ok(!searchParams.has("pkg"));
      if (panel.id === "audio") {
        assert.ok(!searchParams.has("sample") && !searchParams.has("panel"));
      } else {
        assert.equal(searchParams.get("panel"), panel.id);
        assert.equal(searchParams.get("sample"), lessons.get(panel.id).sample);
        assert.equal(searchParams.get("t"), String(lessons.get(panel.id).time));
      }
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
