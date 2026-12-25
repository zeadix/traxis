// Load the public synthetic directory via actual file-backed Blobs. Only the OS picker is mocked.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const base = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const fixture = fileURLToPath(new URL("../public/samples/drive", import.meta.url));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [], network = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.protocol === "local:" || url.pathname.startsWith("/samples/drive/")) network.push(url.pathname);
  });
  await page.addInitScript(() => {
    const test = window.mockDirectory = { calls: [], reads: [], cancel: false, files: [] };
    function directory(name, prefix) {
      return {
        name, kind: "directory",
        async *values() {
          const folders = new Set();
          for (const file of test.files) {
            const path = file.webkitRelativePath;
            if (!path.startsWith(prefix)) continue;
            const relative = path.slice(prefix.length);
            if (!relative.includes("/")) {
              yield { name: relative, kind: "file", getFile: async () => file };
            } else {
              const folder = relative.split("/")[0];
              if (!folders.has(folder)) yield directory(folder, prefix + folder + "/");
              folders.add(folder);
            }
          }
        },
      };
    }
    window.showDirectoryPicker = async options => {
      test.calls.push(options?.mode);
      if (test.cancel) {
        test.cancel = false;
        throw new DOMException("Cancelled", "AbortError");
      }
      return directory("drive", "drive/");
    };
  });

  const gallery = page.locator("dialog[data-launch=gallery]");
  const directory = gallery.locator("[data-launch-directory]");
  const recent = gallery.locator("[data-launch-recent]").filter({ hasText: "drive" });
  const state = () => page.evaluate(() => ({
    calls: window.mockDirectory.calls,
    reads: window.mockDirectory.reads,
    history: JSON.parse(localStorage.getItem("xv-recent") ?? "[]"),
  }));
  async function mount() {
    await gallery.waitFor();
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.webkitdirectory = true;
      input.hidden = true;
      input.id = "synthetic-dir";
      document.body.append(input);
    });
    await page.locator("#synthetic-dir").setInputFiles(fixture);
    await page.evaluate(() => {
      const input = document.querySelector("#synthetic-dir");
      window.mockDirectory.files = Array.from(input.files);
      input.remove();
      // Record completed reads, excluding HEAD requests and directory enumeration.
      function count(blob, path) {
        const read = blob.arrayBuffer.bind(blob);
        const slice = blob.slice.bind(blob);
        blob.arrayBuffer = async () => {
          const bytes = await read();
          window.mockDirectory.reads.push({ path, size: bytes.byteLength });
          return bytes;
        };
        blob.slice = (...args) => count(slice(...args), path);
        return blob;
      }
      for (const file of window.mockDirectory.files) count(file, file.webkitRelativePath);
    });
  }
  async function cancel(button) {
    const before = await state();
    await page.evaluate(() => { window.mockDirectory.cancel = true; });
    await button.click();
    await page.waitForFunction(n => window.mockDirectory.calls.length === n + 1, before.calls.length);
    await gallery.waitFor();
    const after = await state();
    assert.deepEqual(after.reads, before.reads);
    assert.deepEqual(after.history, before.history);
  }
  async function open(button) {
    assert.deepEqual((await state()).reads,[]);
    await button.click();
    await page.locator("[data-xv-workspace]").waitFor();
    assert.equal(await gallery.count(),0);
    assert.equal(await page.locator("[data-source-name]").textContent(),"drive");
    assert.match(await page.locator("[data-source-location]").textContent(), /本地目录|Local directory/);
    await page.keyboard.press("Control+Shift+k");
    const dock = page.locator("[data-demo-dock]");
    await dock.locator("[data-layout-tab=sample]").click();
    assert.equal(await page.locator("dialog[open],[data-layout-library]").count(),0);
    await dock.locator('[data-demo-layout="project:remote"]').click();
    // The JSON row requires an actual decoded message, unlike channel paths in the manifest.
    const cpu = page.locator('[data-panel-type="table"] span').filter({ hasText: /^cpu_pct:\s*$/ });
    await cpu.waitFor();
    assert.ok(Number.isFinite(parseFloat(await cpu.locator("+ span").innerText())));
    const { calls, reads, history } = await state();
    assert.deepEqual(calls, ["read", "read"]);
    assert.ok(reads.some(r => r.path === "drive/index.bin" && r.size > 0));
    assert.ok(reads.some(r => /^drive\/tracks\/.*-pack-.*\.bin$/.test(r.path) && r.size > 0));
    assert.equal(history.filter(r => r.url === "local:drive").length, 1);
  }

  await page.goto(base);
  await mount();
  const skip = gallery.locator("[data-launch-skip]");
  await skip.check();
  await cancel(directory);
  assert.equal(await page.evaluate(() => localStorage.getItem("xv-skip-launch")),null);
  await skip.uncheck();
  await open(directory);
  await page.reload();
  await mount();
  await recent.waitFor();
  assert.deepEqual((await state()).calls, [], "No automatic access after reload");
  await cancel(recent);
  await open(recent);
  assert.deepEqual(network, [], "A local package should stay on its directory resolver");
  assert.deepEqual(errors, []);
  console.log("PASS local XVP directory, cancel, matching, pack reads and recent reselection");
} finally {
  await browser.close();
}
