import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { lessons } from "./lessons.mjs";
import { projectExercise } from "./workshops.mjs";
import { checkTutorials, registry, searchSections, tutorialViewer } from "./pages.mjs";
import { mapDriving, validateProfile } from "../../../apps/web/src/driving/mapping.ts";
import { createTelemetrySource } from "../../../apps/web/src/telemetry/source.ts";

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
      if(section.includes("](/learn/"))assert.ok(section.includes("](/learn/"+sample.id+".webp)"),sample.id+" shared English screenshot");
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

test("driving guides open at a declared moment and include a reusable mapping in every language", () => {
  const pages = checkTutorials();
  const exercises = {
    driveMode:"havp", driveFunctions:"highway-noa", driveParking:"apa",
    driveTimeline:"urban-noa", driveEvents:"takeover",
  };
  for (const [id,sample] of Object.entries(exercises)) {
    const lesson = lessons.get(id);
    assert.equal(lesson.sample,sample);
    assert.ok(registry.samples.find(s=>s.id===sample).events.some(e=>e.time===lesson.time));
    const guides=pages.filter(p=>p.params.tutorial.endsWith("/panels/"+id));
    assert.equal(guides.length,registry.languages.length);
    for (const {content} of guides) {
      assert.ok(content.includes("/vehicle/adas"));
      if (id === "driveFunctions") {
        const profile = validateProfile(JSON.parse(content.split("```json\n")[1].split("\n```")[0]));
        const example = JSON.parse(content.match(/`(\{"data":.+?\})`/)[1]);
        const state = mapDriving([{channel:{id:1,topic:"/parking/status",encoding:"json"}, ns:1000n,
          value:example}],profile);
        assert.equal(state.phase,"PAUSED");
        assert.equal(state.target_slot_id,"B23");
        assert.ok(content.includes("contributes.drivingProfiles"));
      }
      if (id === "driveEvents") assert.ok(content.includes("workspace_time_ns"));
      if (id === "driveTimeline") assert.ok(content.includes("128 MiB"));
      if (id === "driveMode") assert.ok(content.includes("ControlModeReport.mode"));
      if (id === "driveParking") assert.ok(content.includes("remaining_distance"));
    }
  }
});

test("localized tutorial shortcuts point to the instrument table, projects and signal mapping", () => {
  const pages = new Map(checkTutorials().map(({params,content}) => [params.tutorial,content]));
  for (const lang of registry.languages) {
    const base = (lang === "en" ? "" : lang + "/") + "guide/";
    const index = pages.get(base + "learn");
    const basics = pages.get(base + "basics");
    for (const list of [registry.samples,registry.panels,registry.layouts]) {
      assert.ok(index.includes(String(list.length)));
    }
    assert.ok(index.includes("/" + base + "basics#instruments"));
    assert.ok(basics.includes("{#instruments}"));
    for (const route of ["learn","extend","panels/driveMode","panels/driveParking","panels/driveTimeline","panels/driveEvents"]) {
      assert.ok(pages.get(base + route).includes("/" + base + "panels/driveFunctions#mapping"),base + route);
    }
    assert.ok(pages.get(base + "panels/driveFunctions").includes("{#mapping}"));
    for (const [sample,panel] of Object.entries({
      apa:"demoCockpit", arm:"joints", amr:"demoChassis", quadruped:"proR1",
      "quad-flight":"proC3", usv:"proM2", "harbor-ais":"proM2",
    })) {
      const line = basics.split("\n").find(row => row.includes("/" + base + "projects#case-" + sample + ")"));
      assert.ok(line?.includes("/" + base + "panels/" + panel + ")"),lang + " " + sample);
      const layout = registry.layouts.find(item => item.id === "demo:" + sample + ":0" || item.id === "project:" + sample);
      assert.ok(Object.values(layout.types).includes(panel),layout.id);
    }
  }
});

test("lesson readings match the steering, RC, differential and rudder instruments at the exercise time", async () => {
  const read = async (id, topic) => {
    const {sample,time} = lessons.get(id);
    const source = await createTelemetrySource("/samples/" + sample, new AbortController().signal);
    const channel = source.channelIdOf(topic ?? "/" + sample + "/state");
    return seconds => source.decodedAt(channel, (seconds ?? time) * 1e9);
  };
  const wheel = (await read("driveParking","/vehicle/state"))();
  const flight = (await read("proC3"))();
  const boat = await read("proM2");
  const harbor = (await read("proM3"))();
  assert.equal(wheel.gear,"R");
  assert.ok(wheel.steering_deg < 0);
  assert.equal(boat().drive,"differential");
  assert.equal(boat().rudder_deg,undefined);
  assert.doesNotMatch(lessons.get("proM2").input,/rudder_deg/);
  assert.equal(boat(23).port_rpm,boat(23).starboard_rpm);
  const pages = checkTutorials();
  for (const {params,content} of pages) {
    const decimal = value => /^(de|fr)\//.test(params.tutorial) ? value.replace(".",",") : value;
    if (params.tutorial.endsWith("guide/basics")) {
      for (const angle of [-wheel.steering_deg,harbor.rudder_deg,harbor.target_rudder_deg]) {
        assert.ok(content.includes(decimal(angle.toFixed(1)) + "°"));
      }
      assert.ok(content.includes(String(boat().port_rpm - boat().starboard_rpm)));
    }
    if (params.tutorial.endsWith("panels/proC3")) {
      assert.ok(content.includes(decimal(flight.rc[2].toFixed(2))));
      assert.ok(content.includes(Math.round(flight.roll_deg) + "°"));
    }
    if (params.tutorial.endsWith("panels/proM2")) {
      for (const rpm of [boat().port_rpm,boat().starboard_rpm,boat(23).port_rpm]) assert.ok(content.includes(String(rpm)));
    }
  }
});
