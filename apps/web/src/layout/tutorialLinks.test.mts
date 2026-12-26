import test from "node:test";
import assert from "node:assert/strict";
import { panelGuideUrl, tutorialRequest } from "./tutorialLinks.ts";

test("only explicit sample tutorials override gallery defaults", () => {
  const read = (query: string) => tutorialRequest(new URLSearchParams(query));
  for (const query of [
    "panel=wall", "sample=&panel=wall", "sample=drive&pkg=private&panel=video", "sample=fusion&t=10",
    "sample=aeb&layout=default", "sample=aeb&layout=eyJvIjoxfQ==",
    "sample=aeb&layout=https://example.org/my-layout&panel=raw",
  ]) assert.equal(read(query), undefined, query);
  assert.deepEqual(read("sample=fusion&panel=wall&t=14&lang=zh"), {panel:"wall",layout:null});
  for (const layout of ["demo:fusion:1", "project:arm", "template:ros2"]) {
    assert.deepEqual(read("sample=fusion&layout=" + encodeURIComponent(layout)), {panel:null, layout});
  }
});

test("guide links only carry a fixed manual path and the current version", () => {
  for (const locale of ["en", "zh", "de", "fr", "ja"]) {
    const path = (locale === "en" ? "" : locale + "/") + "guide/panels/demoJointCurve.html?v=0.2.0";
    assert.equal(panelGuideUrl("demoJointCurve",locale,"0.2.0"), "https://traxis.zeadix.com/docs/" + path);
    assert.equal(panelGuideUrl("demoJointCurve",locale,"0.2.0",{
      location:new URL("http://127.0.0.1:5183/"), development:true,
    }), "http://localhost:5193/" + path);
  }
  assert.equal(panelGuideUrl("wall","//example.org","v&pkg=hidden"),
    "https://traxis.zeadix.com/docs/guide/panels/wall.html?v=v%26pkg%3Dhidden");
  for (const id of ["", "../a", "//example.org", "wall.html", "raw?pkg=abc", "raw#x", "demo%2f", "x".repeat(65)]) {
    assert.equal(panelGuideUrl(id,"zh","1"), undefined);
  }
});

test("viewer deployments use sibling docs and only trusted build options can override them", () => {
  const url = (base:string, configured?:string) => panelGuideUrl("wall","ja","1",{
    location:new URL(base), configured, development:true,
  });
  const path = "/ja/guide/panels/wall.html?v=1";
  for (const origin of ["http://localhost:5194", "http://127.0.0.1:8788", "https://lab.example"]) {
    for (const pathname of ["/viewer/", "/app", "/app/", "/app/index.html"]) {
      const viewer = origin + pathname + "?docsURL=https://example.org/&pkg=private";
      assert.equal(url(viewer), origin+"/docs"+path);
      assert.equal(url(viewer,"/internal"),origin+"/internal"+path);
      assert.equal(url(viewer,"https://manual.example/help/?x=1#fragment"),"https://manual.example/help"+path);
      for (const invalid of ["javascript:alert(1)", "data:text/html,hello", "http://example.org/", "https://user:pass@site.example"]) {
        assert.equal(url(viewer,invalid), origin+"/docs"+path);
      }
    }
  }
  assert.equal(url("https://lab.example/application/"), "https://traxis.zeadix.com/docs"+path);
  assert.equal(url("tauri://localhost/app/"), "https://traxis.zeadix.com/docs"+path);
});
