/**
 * Dock 两级层级皮肤 e2e：4 皮肤 × 深浅，逐个断言两级窗口标题和边距的计算样式。
 *
 * 背景：这层皮肤规则依赖 DOM 链
 *   .xv-mosaic--outer > .mosaic > .mosaic-root > .mosaic-tile
 * 自研停靠引擎落地时 DOM 多了一层 .mosaic，30 条直接子代选择器全部静默失配——页面退回
 * 旧的带间距圆边磁贴，而 design-skins 只断言 data-skin / 强调色 / 控件圆角，完全没拦住。
 * 两层窗口都按令牌的实际计算值检查，另核实每套深色皮肤的分层及强调色。
 *
 * 注意：内层 dock 嵌在外层「工作区」磁贴内部，所以这里一律用完整直接链选择器，
 * 不能写 `.xv-mosaic--outer .mosaic-tile` 这种后代形式（会连带匹配内层）。
 */
import { chromium } from "playwright";
import { skinIds } from "./lib/skins.mjs";

const URL_BASE = process.env.XV_BASE ?? process.env.APP_URL ?? "http://localhost:5183";
const titanium = {
  "--xv-bg": "#29323e", "--xv-dock-panel": "#35404f", "--xv-dock-panel-bar": "#485366",
  "--xv-dock-panel-border": "#69778b", "--xv-canvas-bg": "#344355",
  "--xv-control-border": "#a7b5c8", "--xv-chrome": "#414b5b",
};
const darkPalette = {
  studio: { ...titanium, "--xv-accent": "#b7deff" },
  cockpit: { ...titanium, "--xv-accent": "#ffdb9f" },
  cloud: {
    "--xv-bg": "#253142", "--xv-dock-panel": "#313b4a", "--xv-dock-panel-bar": "#313b4a",
    "--xv-dock-panel-border": "#48566a", "--xv-canvas-bg": "#313b4a",
    "--xv-control-border": "#a7b5c8", "--xv-chrome": "#253142", "--xv-accent": "#c1baff",
  },
  paper: {
    "--xv-bg": "#2f2b28", "--xv-dock-panel": "#373432", "--xv-dock-panel-bar": "#373432",
    "--xv-dock-panel-border": "#373432", "--xv-canvas-bg": "#373432",
    "--xv-control-border": "#b0a69b", "--xv-chrome": "#2f2b28", "--xv-accent": "#ffb490",
  },
};
const browser = await chromium.launch();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
};
const eq = (a, b) => !!a && !!b && a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

try {
  for (const skin of skinIds) {
    const cloud = skin === "cloud", paper = skin === "paper";
    const outerMargin = cloud ? "4px" : paper ? "0px" : "2px";
    const outerRadius = cloud ? "13px" : paper ? "0px" : "4px";
    const outerBorder = paper ? "0px/1px/1px/0px" : "0px/0px/0px/0px";
    const innerRadius = cloud ? "13px" : paper ? "0px" : "2px";
    const panelHeight = cloud ? "30px" : "29px";
    for (const theme of ["dark", "light"]) {
      const tag = `${skin}/${theme}`;
      const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e).slice(0, 140)));
      await page.goto(`${URL_BASE}/?pkg=/samples/drive&theme=${theme}&skin=${skin}&lang=zh`, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => localStorage.clear());
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
      await page.waitForTimeout(1200);
      // 预置两层 Tab 组：外层 [设置, 布局列表]，内层把前两个视频面板合并
      await page.evaluate(() => {
        const key = "xv-layout:/samples/drive";
        const l = JSON.parse(localStorage.getItem(key));
        if (!l) return;
        l.outerTree = { type: "split", direction: "row", children: ["workspace", { type: "tabs", tabs: ["settings", "layouts"], activeTabIndex: 0 }], splitPercentages: [78, 22] };
        const leaves = [];
        const walk = (n) => {
          if (typeof n === "string") return leaves.push(n);
          if (n.type === "tabs") return n.tabs.forEach((t) => leaves.push(t));
          n.children.forEach(walk);
        };
        walk(l.inner.tree);
        const [a, b] = leaves;
        const strip = (n) => {
          if (typeof n === "string") return n === a || n === b ? null : n;
          if (n.type === "tabs") {
            const tabs = n.tabs.filter((t) => t !== a && t !== b);
            return tabs.length === 0 ? null : tabs.length === 1 ? tabs[0] : { ...n, tabs, activeTabIndex: 0 };
          }
          const children = n.children.map(strip).filter(Boolean);
          return children.length === 0 ? null : children.length === 1 ? children[0] : { ...n, children };
        };
        const rest = strip(l.inner.tree);
        l.inner.tree = rest
          ? { type: "split", direction: "row", children: [{ type: "tabs", tabs: [a, b], activeTabIndex: 0 }, rest], splitPercentages: [40, 60] }
          : { type: "tabs", tabs: [a, b], activeTabIndex: 0 };
        localStorage.setItem(key, JSON.stringify(l));
      });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.body.innerText.includes("视频轨"), { timeout: 120_000 });
      await page.waitForTimeout(1200);

      const s = await page.evaluate((colors) => {
        const ROOT = (layer) => `.xv-mosaic--${layer} > .mosaic > .mosaic-root`;
        const tokenColor = (name) => {
          const p = document.createElement("div");
          p.style.background = `var(${name})`;
          document.querySelector(".xv-desk").appendChild(p);
          const v = getComputedStyle(p).backgroundColor;
          p.remove();
          return v;
        };
        const read = (sel, props, pseudo = null) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = getComputedStyle(el, pseudo);
          return Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)]));
        };
        const all = (sel, fn) => Array.from(document.querySelectorAll(sel)).map(fn);
        const chainOk = (layer) => {
          const el = document.querySelector(`${ROOT(layer)} > [data-dock-leaf]`);
          return !!el && el.parentElement === document.querySelector(`${ROOT(layer)}`) &&
            el.parentElement.parentElement.classList.contains("mosaic") &&
            el.parentElement.parentElement.parentElement.classList.contains(`xv-mosaic--${layer}`);
        };
        const css = getComputedStyle(document.documentElement);
        return {
          skin: document.documentElement.dataset.skin,
          theme: document.documentElement.dataset.theme,
          palette: Object.fromEntries(colors.map(t => [t, css.getPropertyValue(t).trim().toLowerCase()])),
          header: read(".xv-header", ["background-color"]),
          status: read(".xv-statusbar", ["background-color"]),
          backdrop: read(".xv-app", ["background-image"]),
          rail: read(".xv-switches", ["flex-direction", "border-radius"]),
          tokens: Object.fromEntries(["--shell-rail","--shell-line","--xv-bg-elevated","--xv-chrome", "--xv-dock-bg", "--xv-dock-rail", "--xv-dock-stage", "--xv-dock-panel", "--xv-dock-panel-bar", "--xv-dock-panel-border", "--xv-dock-panel-border-hover", "--xv-accent"].map((t) => [t, tokenColor(t)])),
          chain: { inner: chainOk("inner"), outer: chainOk("outer") },
          outerRoot: read(ROOT("outer"), ["background-color"]),
          outerTiles: all(`${ROOT("outer")} > :is(.mosaic-tile, .mosaic-tabs-container)`, (el) => {
            const cs = getComputedStyle(el);
            return { workspace: !!el.querySelector(".xv-mosaic-window--workspace"), margin: cs.margin, bw: `${cs.borderTopWidth}/${cs.borderRightWidth}/${cs.borderBottomWidth}/${cs.borderLeftWidth}`, radius: cs.borderRadius, bg: cs.backgroundColor };
          }),
          viewToolbar: read(".xv-mosaic-window--workspace > .mosaic-window-toolbar", ["height", "background-color"]),
          wsTitle: read(".xv-mosaic-window--workspace > .mosaic-window-toolbar .mosaic-window-title", ["background-color", "box-shadow", "border-radius"]),
          wsMarker: read(".xv-mosaic-window--workspace > .mosaic-window-toolbar .mosaic-window-title", ["background-color", "display", "width"], "::before"),
          innerDock: read(".xv-mosaic--inner", ["background-color"]),
          innerRoot: read(ROOT("inner"), ["background-color"]),
          divider: read(`${ROOT("inner")} > .mosaic-split.-row .mosaic-split-line`, ["width","background-color"]),
          rule: tokenColor("--xv-border"),
          innerTiles: all(`${ROOT("inner")} > :is(.mosaic-tile, .mosaic-tabs-container)`, (el) => {
            const cs = getComputedStyle(el);
            return { margin: cs.margin, bw: cs.borderTopWidth, bc: cs.borderTopColor, radius: cs.borderRadius, bg: cs.backgroundColor };
          }),
          panelToolbar: read(`.xv-mosaic-window--panel > .mosaic-window-toolbar`, ["height", "background-color"]),
          outerTabBar: read(`${ROOT("outer")} > .mosaic-tabs-container > .mosaic-tab-bar`, ["height", "background-color"]),
          outerTabBtn: read(`${ROOT("outer")} > .mosaic-tabs-container .mosaic-tab-button`, ["height", "border-radius"]),
          outerTabViewToolbar: read(`${ROOT("outer")} > .mosaic-tabs-container > .mosaic-tile > .xv-tile-frame > .xv-mosaic-window--view > .mosaic-window-toolbar`, ["display"]),
          innerTabBar: read(`${ROOT("inner")} > .mosaic-tabs-container > .mosaic-tab-bar`, ["height", "background-color"]),
          innerTabBtn: read(`${ROOT("inner")} > .mosaic-tabs-container .mosaic-tab-button`, ["height", "border-radius"]),
          innerTabPanelToolbar: read(`${ROOT("inner")} > .mosaic-tabs-container > .mosaic-tile > .xv-tile-frame > .xv-mosaic-window--panel > .mosaic-window-toolbar`, ["display"]),
        };
      }, Object.keys(darkPalette[skin]));
      const tk = s.tokens;
      const clear = "rgba(0,0,0,0)";
      const panelBar = theme === "dark" ? tk["--xv-dock-panel-bar"] : tk["--xv-bg-elevated"];
      check(`[${tag}] 皮肤及主题生效`, s.skin === skin && s.theme === theme, `${s.skin}/${s.theme}`);
      if (theme === "dark") {
        const expected = darkPalette[skin];
        check(`[${tag}] 深色层级与皮肤强调色`,
          Object.entries(expected).every(([token, value]) => s.palette[token] === value), JSON.stringify(s.palette));
      }
      check(`[${tag}] 顶栏与状态栏`, [s.header, s.status].every(bar => eq(bar?.["background-color"], cloud ? clear : tk["--xv-chrome"])),
        JSON.stringify([s.header, s.status]));
      check(`[${tag}] 窗口开关方向`, s.rail?.["flex-direction"] === (paper ? "row" : "column"), JSON.stringify(s.rail));
      if (cloud) {
        check(`[${tag}] 渐变底色和悬浮圆角栏`, s.backdrop?.["background-image"].includes("gradient(") &&
          parseFloat(s.rail["border-radius"]) > 0, JSON.stringify(s.rail));
      }
      check(`[${tag}] DOM 链契约：叶子磁贴的父链 = .mosaic-root ← .mosaic ← .xv-mosaic--{outer,inner}`, s.chain.outer && s.chain.inner, JSON.stringify(s.chain));
      check(`[${tag}] 外层根 / 内层画布底色`, eq(s.outerRoot["background-color"], cloud ? clear : tk["--shell-line"]) && eq(s.innerDock["background-color"], cloud ? clear : tk["--xv-dock-stage"]) && eq(s.innerRoot["background-color"], clear),
        `${s.outerRoot["background-color"]} | ${s.innerDock["background-color"]} | ${s.innerRoot["background-color"]}`);
      const outerOk = s.outerTiles.length >= 2 && s.outerTiles.every(t =>
        t.margin === outerMargin && t.bw === outerBorder && t.radius === outerRadius &&
        eq(t.bg, cloud && t.workspace ? clear : tk["--xv-bg-elevated"]));
      check(`[${tag}] 外层视图边距、边框、圆角和底色`, outerOk, JSON.stringify(s.outerTiles));
      check(`[${tag}] 视图 34px 标签轨`, s.viewToolbar?.height === "34px" && eq(s.viewToolbar["background-color"], cloud ? clear : tk["--shell-rail"]), JSON.stringify(s.viewToolbar));
      const marker = paper
        ? s.wsMarker.display !== "none" && s.wsMarker.width === "4px" && eq(s.wsMarker["background-color"], tk["--xv-accent"])
        : cloud ? s.wsTitle["border-radius"] === "13px" : s.wsTitle["box-shadow"].includes(tk["--xv-accent"]);
      check(`[${tag}] 工作区页签底色和选中标识`,
        eq(s.wsTitle["background-color"], paper ? clear : tk["--xv-bg-elevated"]) && marker, JSON.stringify([s.wsTitle, s.wsMarker]));
      const innerOk = s.innerTiles.length >= 2 && s.innerTiles.every(t =>
        t.margin === "4px" && t.bw === "1px" && eq(t.bc, tk["--xv-dock-panel-border"]) &&
        t.radius === innerRadius && eq(t.bg, tk["--xv-dock-panel"]));
      check(`[${tag}] 内层保留 5px 拖拽余量，边框、圆角与底色随皮肤切换`, innerOk, JSON.stringify(s.innerTiles[0]));
      if (paper) check(`[${tag}] 素纸相邻面板共用单条细线`,
        s.divider?.width === "1px" && eq(s.divider["background-color"], s.rule)
          && s.innerTiles.every(tile => eq(tile.bc, tile.bg)), JSON.stringify(s.divider));
      check(`[${tag}] 子面板 ${panelHeight} 轻眉条`, s.panelToolbar?.height === panelHeight && eq(s.panelToolbar["background-color"], panelBar), JSON.stringify(s.panelToolbar));
      check(`[${tag}] 外层 Tab 组与单视图同轨，隐藏重复标题栏`,
        s.outerTabBar?.height === "34px" && eq(s.outerTabBar["background-color"], tk["--shell-rail"]) && s.outerTabBtn?.height === (cloud ? "26px" : "34px") && s.outerTabBtn["border-radius"] === (cloud ? "13px" : "0px") && s.outerTabViewToolbar?.display === "none",
        JSON.stringify([s.outerTabBar, s.outerTabBtn, s.outerTabViewToolbar]));
      check(`[${tag}] 内层 Tab 组：${panelHeight} 底线文字条 / 隐藏重复眉条`,
        s.innerTabBar?.height === panelHeight && eq(s.innerTabBar["background-color"], panelBar) && s.innerTabBtn?.height === "22px" && s.innerTabBtn["border-radius"] === "0px" && s.innerTabPanelToolbar?.display === "none",
        JSON.stringify([s.innerTabBar, s.innerTabBtn, s.innerTabPanelToolbar]));

      // 悬停（等过渡结束）：外层分割线强调 / 内层磁贴边框微亮
      await page.locator(`${".xv-mosaic--outer"} > .mosaic > .mosaic-root > .mosaic-split`).first().hover({ force: true });
      await page.waitForTimeout(450);
      const splitLine = await page.evaluate(() => getComputedStyle(document.querySelector(".xv-mosaic--outer > .mosaic > .mosaic-root > .mosaic-split:hover .mosaic-split-line")).backgroundColor);
      check(`[${tag}] 外层分割线悬停强调色`, eq(splitLine, tk["--xv-accent"]), splitLine);
      const leaf = page.locator(".xv-mosaic--inner > .mosaic > .mosaic-root > .mosaic-tile[data-dock-leaf]").first();
      await leaf.hover();
      await page.waitForTimeout(450);
      const hoverBorder = await leaf.evaluate(el => el.matches(":hover") ? getComputedStyle(el).borderTopColor : null);
      check(`[${tag}] 内层磁贴悬停边框`, eq(hoverBorder, tk["--xv-dock-panel-border-hover"]), `${hoverBorder} vs ${tk["--xv-dock-panel-border-hover"]}`);
      // 选中：在子面板内容上按下指针 → 设置窗切到它，边框带强调色
      await leaf.click();
      await page.mouse.move(4, 4); // 移开鼠标，排除悬停态
      await page.waitForTimeout(450);
      const selBorder = await page.evaluate(() => {
        const el = document.querySelector(".xv-mosaic--inner > .mosaic > .mosaic-root > .mosaic-tile:has(> .xv-tile-frame > .xv-mosaic-window--panel.is-selected)");
        return el ? getComputedStyle(el).borderTopColor : null;
      });
      check(`[${tag}] 选中子面板边框呼应强调色`, !!selBorder && !eq(selBorder, tk["--xv-dock-panel-border"]) && !eq(selBorder, tk["--xv-dock-panel-border-hover"]), String(selBorder));
      check(`[${tag}] 无页面错误`, errors.length === 0, errors.slice(0, 2).join(" | "));
      await page.close();
    }
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(failed ? `FAIL Dock 层级皮肤：${failed}/${results.length} 项未通过` : `OK Dock 层级皮肤全部通过（${results.length} 项，${skinIds.length * 2} 套皮肤）`);
process.exit(failed ? 1 : 0);
