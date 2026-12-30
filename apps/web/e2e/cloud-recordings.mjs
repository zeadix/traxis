import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { mapRecording } from "./lib/map-recording.mjs";

const base = new URL(process.env.APP_URL ?? "http://localhost:5183");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const fixture = mapRecording();
  const recording = {
    id: "00112233445566778899aabbccddeeff",
    name: "Survey.mcap", tags: ["survey"], bytes: fixture.length, createdAt: "2026-01-01T00:00:00Z",
    url: "/cloud/media/00112233445566778899aabbccddeeff/recording.mcap",
  };
  const otherId = "d".repeat(31) + "e";
  const other = { id:otherId, name:"Comparison run", url:"/cloud/media/" + otherId + "/recording.xvp" };
  const clip = { id: "d".repeat(32), url: recording.url, start: 1, end: 2 };
  let uploads = 0;
  let created = 0;
  let searches = 0;
  let librarySearches = 0;
  await page.route("**/cloud/api/recordings**", route => {
    const request = route.request();
    if (request.method() === "GET")
      return route.fulfill({ json: { role: "editor", recordings: [recording], truncated: false } });
    if (new URL(request.url()).pathname === "/cloud/api/recordings/message-search") {
      assert.equal(new URL(request.url()).search, "");
      assert.deepEqual(request.postDataJSON(), { q:"道路", recordings:"survey" });
      librarySearches++;
      return route.fulfill({ json:{status:"ready", coverage:{recordings:3,indexed:2,partial:1}, results:[
        {topic:"/planning",time:"1700000001000000000",seconds:1,snippet:"道路通行",recording},
        {topic:"/planning",time:"1700000004000000000",seconds:4,snippet:"道路测试",recording:other},
      ]} });
    }
    if (new URL(request.url()).pathname.endsWith("/message-search")) {
      assert.equal(new URL(request.url()).search, "");
      assert.deepEqual(request.postDataJSON(), { q: "道路" });
      searches++;
      return route.fulfill({ json: {status:"ready", partial:true, results:[
        {topic:"/planning", time:"1700000001000000000", seconds:1, snippet:"道路通行"},
      ]} });
    }
    if (new URL(request.url()).pathname.endsWith("/clips")) {
      assert.deepEqual(request.postDataJSON(), { start: 1, end: 2 });
      created++;
      return route.fulfill({ status: 201, json: clip });
    }
    assert.equal(request.headers()["x-traxis-filename"], recording.name);
    assert.equal(request.postDataBuffer()?.length, fixture.length);
    uploads++;
    return route.fulfill({ status: 201, json: recording });
  });
  const layout = JSON.parse(readFileSync("public/samples/drive/layout.json", "utf8"));
  layout.inner = { version: 1, tree: "lib", windows: { lib: { id: "lib", type: "library", bindId: null } } };
  base.search = new URLSearchParams({ pkg: "/samples/drive", lang: "en", layout: Buffer.from(JSON.stringify(layout)).toString("base64url") });
  await page.goto(base.href);
  await page.getByRole("button", { name: "Team index", exact: true }).click();
  await page.getByRole("button", { name: "Private team recordings", exact: true }).click();
  const cloud = page.getByRole("region", { name: "Private team recordings" });
  await cloud.getByRole("button", { name: "Search names and tags" }).click();
  const download = cloud.getByRole("link", { name: recording.name });
  await download.waitFor();
  assert.equal(new URL(await download.getAttribute("href")).searchParams.get("pkg"), recording.url);
  await cloud.locator('input[accept=".mcap,.xvp"]').setInputFiles({
    name: recording.name, mimeType: "application/octet-stream", buffer: fixture,
  });
  await cloud.getByText("Changes saved").waitFor();
  assert.equal(uploads, 1);
  await cloud.getByRole("button", {name:"Recording message search"}).click();
  await cloud.getByRole("searchbox", {name:"Search message bodies"}).fill("道路");
  await cloud.getByRole("button", {name:"Find messages"}).click();
  const match = cloud.getByRole("link", {name:/\/planning/});
  await match.waitFor();
  assert.equal(new URL(await match.getAttribute("href")).searchParams.get("t"), "1");
  await cloud.getByText("Scan limit reached.", {exact:false}).waitFor();
  assert.equal(searches, 1);
  await cloud.getByRole("button",{name:"Search across recordings",exact:true}).click();
  const library=cloud.getByRole("region",{name:"Search across recordings"});
  await library.getByRole("searchbox",{name:"Search message bodies"}).fill("道路");
  await library.getByLabel("Filter by recording name or tag (optional)").fill("survey");
  await library.getByRole("button",{name:"Find messages"}).click();
  await library.getByText("Recordings indexed: 2/3 · Partial indexes: 1",{exact:true}).waitFor();
  const hit=library.getByRole("link",{name:/Comparison run/});
  const hitUrl=new URL(await hit.getAttribute("href"));
  assert.equal(hitUrl.searchParams.get("pkg"),other.url);
  assert.equal(hitUrl.searchParams.get("t"),"4");
  assert.equal(librarySearches,1);
  await cloud.getByRole("button", { name: "Create clip bookmark" }).click();
  await cloud.getByLabel("Start (s)").fill("1");
  await cloud.getByLabel("End (s)").fill("2");
  await cloud.getByRole("button", { name: "Create clip bookmark" }).first().click();
  const link = await cloud.getByRole("link", { name: "Open clip bookmark" }).getAttribute("href");
  assert.equal(new URL(link).searchParams.get("clip"), clip.id);
  assert.equal(created, 1);
  await page.route("**/cloud/api/clips/**", route => route.fulfill({ status: 403 }));
  await page.goto(link);
  await page.getByRole("alert").filter({ hasText: "bookmark expiry" }).waitFor();
  await page.unroute("**/cloud/api/clips/**");
  await page.route("**/cloud/api/clips/**", route => route.fulfill({ json: clip }));
  let ranges = 0;
  await page.route("**" + recording.url, route => {
    const request = route.request();
    const bytes = request.headers().range?.match(/^bytes=(\d+)-(\d+)$/);
    const headers = { etag: '"fixture"', "accept-ranges": "bytes", "cache-control": "private, no-store" };
    if (!bytes) return route.fulfill({ status: 200, headers: { ...headers, "content-length": String(fixture.length) } });
    const start = Number(bytes[1]);
    const end = Math.min(Number(bytes[2]), fixture.length - 1);
    ranges++;
    return route.fulfill({ status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${fixture.length}` },
      body: fixture.subarray(start, end + 1) });
  });
  await page.goto(link);
  await page.waitForFunction(() => Math.abs(Number(document.querySelector(".xv-timeline")?.getAttribute("aria-valuenow")) - 1) < .05);
  assert.ok(ranges > 0);
  console.log("OK private list, upload, bookmark playback by range, and revoked access");
} finally {
  await browser.close();
}
