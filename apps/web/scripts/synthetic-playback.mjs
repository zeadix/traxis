import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import { angleRenderer, gpuLaunchOptions } from "../e2e/lib/native-gpu.mjs";

const web = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(web, "../..");
export async function withRecording(generate, verify) {
  const temp = mkdtempSync(path.join(tmpdir(), "traxis-playback-"));
  let server, browser;
  try {
    const inputs = generate({root, temp});
    server = await createServer({root:web, server:{host:"127.0.0.1", port:0}, logLevel:"error"});
    await server.listen();
    browser = await chromium.launch(gpuLaunchOptions());
    console.log("Chromium", browser.version(), await angleRenderer(browser));
    await verify(browser, new URL(server.resolvedUrls.local[0]).origin, inputs);
  } finally {
    await browser?.close();
    await server?.close();
    rmSync(temp, {recursive:true, force:true});
  }
}

// Only serve the generated pack's known files, using the same range semantics
// for page and worker requests. Keep fixtures out of the checkout.
export async function servePack(page, origin, source, folder, reads) {
  await page.context().route(origin+source+"/**", async route => {
    const request = route.request();
    const file = new URL(request.url()).pathname.slice(source.length+1);
    if (!/^(index\.bin|manifest\.json|tracks\/track-\d+-pack-\d+\.bin)$/.test(file))
      return route.fulfill({status:404});
    const bytes = readFileSync(path.join(folder,file));
    const headers = {
      "content-type":file.endsWith(".json")?"application/json":"application/octet-stream",
      "content-length":String(bytes.length),"accept-ranges":"bytes",
    };
    if (request.method()==="HEAD") return route.fulfill({headers,status:200});
    const requested = request.headers().range;
    if (!requested) return route.fulfill({status:200, headers, body:bytes});
    const span = /^bytes=(\d+)-(\d+)$/.exec(requested);
    if (!span || +span[2]>=bytes.length) return route.fulfill({status:416});
    const from=Number(span[1]), to=Number(span[2]);
    if (file.startsWith("tracks/")) reads.push([from,to]);
    headers["content-range"] = `bytes ${from}-${to}/${bytes.length}`;
    headers["content-length"] = String(to-from+1);
    return route.fulfill({status:206,headers,body:bytes.subarray(from,to+1)});
  });
}
