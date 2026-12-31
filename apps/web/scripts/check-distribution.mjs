/** Exercise the desktop interface before embedding it in the native shell against the live public sample origin. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import { chromium } from "playwright";

const site = "https://traxis.zeadix.com";
const catalog = site + "/samples/catalog.json";
const mime = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".png": "image/png",
  ".woff2": "font/woff2",
};

async function serve(dir, prefix, version) {
  const root = resolve(dir);
  const files = await readdir(root, {recursive:true});
  assert(files.includes("index.html") && files.includes("version.json"));
  assert.equal(JSON.parse(await readFile(resolve(root,"version.json"),"utf8")).version,version);
  for (const file of files) {
    assert(!/(^|\/)(?:samples|ros-samples|\.dev-samples)(\/|$)|\.(xvp|mcap|bag|db3)$/i.test(file),file);
  }
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url,"http://localhost");
      assert(url.pathname.startsWith(prefix));
      const file = resolve(root,decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html");
      assert(file.startsWith(root + sep));
      const content = await readFile(file);
      res.writeHead(200,{
        "Content-Type":mime[extname(file)] || "application/octet-stream",
        "Cross-Origin-Opener-Policy":"same-origin", "Cross-Origin-Embedder-Policy":"require-corp",
      });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  return {server, url:"http://127.0.0.1:" + server.address().port + prefix};
}

export async function visit(browser,url,id) {
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:1440,height:960}});
  page.setDefaultTimeout(45000);
  const errors = [], ranges = [];
  let sampleVersion;
  page.on("pageerror",e=>errors.push(e.message));
  page.on("response",r=>{
    const u = new URL(r.url());
    if (r.status() === 206 && u.origin === site && u.pathname.startsWith("/samples/v/"+sampleVersion+"/samples/"+id+"/")) {
      if (r.headers()["x-traxis-sample-version"] !== sampleVersion) errors.push("Sample version mismatch: "+u.pathname);
      ranges.push(r.headers()["content-range"]);
    }
    // The car sample has no URDF. Loading the robot model is mandatory for the arm.
    const required = /\.(bin|js|wasm|css)$|manifest\.json$/.test(u.pathname) ||
      (id === "arm" && u.pathname.endsWith(".urdf"));
    if (r.status() >= 400 && required) {
      errors.push(String(r.status())+" "+u.pathname);
    }
  });
  try {
    const loaded = page.waitForResponse(r=>r.url()===catalog && r.status()===200);
    const [response] = await Promise.all([loaded,page.goto(url+"?lang=zh",{waitUntil:"domcontentloaded"})]);
    sampleVersion = response.headers()["x-traxis-sample-version"];
    assert.match(sampleVersion ?? "", /^[a-f0-9]{64}$/, "Expected a pinned public sample catalog");
    await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.samples?.length>=11,"traxis.samples:"+catalog);
    await page.waitForFunction(()=>document.querySelectorAll("[data-sample-id]").length >= 47);
    await page.locator('[data-sample-id="'+id+'"]').click();
    await page.locator("dialog[data-launch]").waitFor({state:"hidden"});
    await page.locator("[data-scene-backend]").first().waitFor();
    if (id === "drive") {
      const selector = "[data-xv-video] canvas[data-pts-us]";
      await page.waitForFunction(s=>document.querySelectorAll(s).length === 4,selector);
      const pts = await page.locator(selector).evaluateAll(cs=>cs.map(c=>Number(c.dataset.ptsUs)));
      await page.locator('button[aria-label="播放"],button[aria-label="Play"]').first().click();
      await page.waitForFunction(({s,t})=>{
        const cams = Array.from(document.querySelectorAll(s));
        return cams.length === 4 && cams.every((c,i)=>Number(c.dataset.ptsUs)>t[i]);
      }, {s:selector,t:pts});
      await page.locator('button[aria-label="暂停"],button[aria-label="Pause"]').first().click();
    } else if (id === "arm") {
      await page.waitForFunction(()=>document.querySelector("[data-scene-stats]")?.dataset.sceneStats.includes("URDF") &&
        document.querySelector('[data-robot-status="ready"]') && !document.querySelector('[data-robot-status]:not([data-robot-status="ready"])'));
      assert.equal(await page.locator(".rb-joints tbody tr").count(),7);
    } else {
      await page.waitForFunction(()=>window.__xvSceneRef?.points?.vertexCount>200000 &&
        document.querySelectorAll("[data-camera] [data-projection-ns]").length === 4);
    }
    if (id !== "fusion") assert(ranges.length && ranges.every(r=>/^bytes \d+-\d+\/\d+$/.test(r)),JSON.stringify(ranges));
    assert.deepEqual(errors,[]);
    console.log("Verified",url,id,ranges.length,"partial responses");
  } catch(e) {
    console.error(id,errors,await page.locator("[data-panel-type]").evaluateAll(nodes=>nodes.map(n=>n.dataset.panelType)));
    throw e;
  } finally {
    await page.close();
  }
}

export async function check(browser,dir,prefix,version) {
  const {server,url} = await serve(dir,prefix,version);
  try {
    for(const sample of ["drive","arm","fusion"]) await visit(browser,url,sample);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [root,version] = process.argv.slice(2);
  const browser = await chromium.launch({args:["--enable-unsafe-swiftshader"]});
  try {
    await check(browser,root,"/",version);
  } finally {
    await browser.close();
  }
}
