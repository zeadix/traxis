import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initSkin, initTheme } from "./theme";
import { initLang, t } from "./i18n";

// 渲染前先落主题、皮肤与语言，避免首帧闪烁。
initTheme();
initSkin();
void initLang().then(async () => {
  const root = createRoot(document.getElementById("root")!);
  const clip = new URLSearchParams(location.search).get("clip");
  if (clip) {
    try {
      root.render(<p role="status">{t("app.loading")}</p>);
      const { openCloudClip } = await import("./cloudLinks");
      const target = await openCloudClip(clip);
      const locale = new URLSearchParams(location.search).get("lang");
      if (locale) target.searchParams.set("lang", locale);
      history.replaceState(history.state, "", target);
      root.render(<App />);
    } catch {
      root.render(<main><p role="alert">{t("cloud.clipUnavailable")}</p>
        <a href={location.pathname}>{t("start.page")}</a></main>);
    }
    return;
  }
  root.render(<App />);
});
