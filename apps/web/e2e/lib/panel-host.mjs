import { dismissLaunch } from "./launch.mjs";

// Mount real panels with a deterministic in-memory source and the same React
// instance as the Vite app. No private recording or dev-only product hooks.
export async function panelHost(page) {
  await page.goto((process.env.XV_BASE??process.env.APP_URL??"http://localhost:5183")+"/?lang=zh&theme=dark");
  await dismissLaunch(page);
  await page.evaluate(async () => {
    const dep = file => performance.getEntriesByType("resource")
      .find(r => new URL(r.name).pathname.endsWith("/" + file + ".js"))?.name;
    const { createElement: h } = (await import(dep("react"))).default;
    const { createRoot } = (await import(dep("react-dom_client"))).default;
    const host = document.createElement("div");
    host.id = "panel-fixture";
    host.className = "xv-panel-content";
    host.style.cssText = "position:fixed;left:0;top:0;width:380px;height:280px;z-index:99990;background:var(--xv-bg)";
    document.body.append(host);
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    window.fixture = { host, h, root: createRoot(host), base64: canvas.toDataURL().split(",")[1] };
  });
}
