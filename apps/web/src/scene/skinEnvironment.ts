import { getSkin, getTheme, themeColor, type Theme } from "../theme";
import { resolveSceneStyle, type SceneStyle } from "./appearance";

const tokens = {
  skyTop: "--xv-3d-sky-top", skyHorizon: "--xv-3d-sky-horizon",
  ground: "--xv-3d-ground", groundFar: "--xv-3d-ground-far",
  grid: "--xv-3d-grid", background: "--xv-canvas-bg",
  text: "--xv-text", border: "--xv-border",
};

// The color inputs and scene renderer both need full six-digit hex values,
// even when the production stylesheet has shortened e.g. a gray to three digits.
function colors(get: (token: string) => string) {
  return Object.fromEntries(Object.entries(tokens).map(([key, token]) => {
    const value = get(token).trim();
    return [key, /^#[a-f\d]{3}$/i.test(value) ? value.replace(/[^#]/g, "$&$&") : value];
  }));
}

export function sceneAppearance(style: SceneStyle) {
  return resolveSceneStyle(style, getTheme(), colors(themeColor));
}

// Only used by the open custom palette editor. Read the other theme's
// declarations without switching the document theme or touching the renderer.
export function previewEnvironment(theme: Theme, preset: SceneStyle["preset"]) {
  if (theme === getTheme()) return sceneAppearance({ preset }).environment;
  const probe = document.createElement("html");
  probe.dataset.skin = getSkin();
  probe.dataset.theme = theme;
  let palette = {};
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; } // Cross-origin extension styles.
    for (const rule of rules) {
      if (!(rule instanceof CSSStyleRule) || !rule.style.getPropertyValue(tokens.skyTop)) continue;
      if (!probe.matches(rule.selectorText.replace(/^:root/, "html"))) continue;
      palette = colors(token => rule.style.getPropertyValue(token));
    }
  }
  return resolveSceneStyle({ preset }, theme, palette).environment;
}
