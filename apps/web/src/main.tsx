import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initSkin, initTheme } from "./theme";
import { initLang } from "./i18n";

// 渲染前先落主题、皮肤与语言，避免首帧闪烁。
initTheme();
initSkin();
void initLang().then(() => createRoot(document.getElementById("root")!).render(<App />));
