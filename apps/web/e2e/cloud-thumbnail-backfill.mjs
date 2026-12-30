import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mapRecording } from "./lib/map-recording.mjs";

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const fixture = mapRecording();
  const open = "/synthetic-thumbnail-workspace.mcap";
  const endpoint = "/cloud/api/recordings";
  const recording = (id, name, hasThumbnail) => ({
    id, name, hasThumbnail, tags: ["survey"], bytes: fixture.length,
    createdAt: "2026-01-01T00:00:00Z", url: `/cloud/media/${id}/recording.mcap`,
  });
  const legacy = recording("a".repeat(32), "Survey legacy", false);
  const manual = recording("b".repeat(32), "Survey manual", true);
  const empty = recording("c".repeat(32), "Survey empty", false);
  const ids = [legacy.id, empty.id];
  let queued = 0;
  let complete = false;
  await page.route("**" + open, route => {
    const headers = { etag: '"workspace"', "accept-ranges": "bytes", "cache-control": "no-store" };
    const range = route.request().headers().range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) return route.fulfill({ status: 200, headers, body: fixture });
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), fixture.length - 1);
    return route.fulfill({ status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${fixture.length}` },
      body: fixture.subarray(start, end + 1) });
  });
  await page.route("**" + endpoint + "**", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") {
      assert.equal(url.pathname, endpoint + "/thumbnail-backfill");
      assert.deepEqual(request.postDataJSON(), { ids });
      queued++;
      return route.fulfill({ status: 202, json: { queued: 2, skipped: 0, busy: 0 } });
    }
    if (url.pathname.endsWith("/thumbnail")) {
      const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGMkAAAAASUVORK5CYII=", "base64");
      return route.fulfill({ contentType: "image/png", body: pixel });
    }
    assert.equal(url.searchParams.get("q"), "Survey");
    return route.fulfill({ json: { role: "editor", truncated: false,
      recordings: [{ ...legacy, hasThumbnail: complete }, manual, empty],
      thumbnailBackfill: { candidates: queued ? [] : ids, batchSize: 16,
        states: complete ? { [empty.id]: "unavailable" } : queued ? { [legacy.id]: "pending", [empty.id]: "pending" } : {} },
    } });
  });
  const layout = { version: 2, outerWindows: {}, outerTree: "workspace",
    inner: { version: 1, tree: "lib", windows: { lib: { id: "lib", type: "library", bindId: null } } } };
  const url = new URL(process.env.APP_URL ?? "http://localhost:5183");
  url.search = new URLSearchParams({ pkg: open, lang: "en", layout: Buffer.from(JSON.stringify(layout)).toString("base64url") });
  await page.goto(url.href);
  await page.getByRole("button", { name: "Team index", exact: true }).click();
  await page.getByRole("button", { name: "Private team recordings", exact: true }).click();
  const library = page.getByRole("region", { name: "Private team recordings" });
  await library.getByRole("searchbox", { name: "Search names and tags" }).fill("Survey");
  await library.getByRole("button", { name: "Search names and tags" }).click();
  const existing = library.locator(`img[src="${endpoint}/${manual.id}/thumbnail"]`);
  await existing.waitFor();
  await library.getByRole("button", { name: "Generate missing thumbnails" }).click();
  await library.getByText("Generating thumbnail", { exact: true }).nth(1).waitFor();
  assert.equal(await existing.count(), 1);
  complete = true;
  await library.locator(`img[src="${endpoint}/${legacy.id}/thumbnail"]`).waitFor();
  await library.getByText("Automatic thumbnail unavailable").waitFor();
  assert.equal(await library.getByRole("button", { name: "Generate missing thumbnails" }).count(), 0);
  assert.equal(queued, 1);
  console.log("OK private recording thumbnail backfill, query retention, automatic refresh and unavailable preview");
} finally {
  await browser.close();
}
