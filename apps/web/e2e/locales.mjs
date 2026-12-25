import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch();
const base = process.env.XV_BASE ?? "http://localhost:5183";
try {
  const page = await browser.newPage({viewport:{width:1400,height:860}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(9000);
  const at = selector => page.locator(selector);
  for (const [id, home, edit] of [["de","Startseite","Bearbeiten"],["ja","スタートページ","編集"],["fr","Accueil","Édition"]]) {
    await page.goto(base+"/?lang="+id);
    await page.getByRole("dialog",{name:home,exact:true}).waitFor();
    assert.equal(await at("html").getAttribute("lang"),id);
    const aeb = at("[data-sample-id=aeb] b");
    assert.equal(await aeb.innerText(), {de:"Notbremsung in der Stadt",ja:"市街地での緊急ブレーキ",fr:"Freinage d’urgence en ville"}[id]);
    await at("[data-sample-id=aeb]").click();
    await at("[data-panel-id]").first().waitFor();
    await at(`[data-shell-menu="${edit}"]`).waitFor();
    assert.equal(await at("[data-source-name]").innerText(),{de:"Notbremsung in der Stadt",ja:"市街地での緊急ブレーキ",fr:"Freinage d’urgence en ville"}[id]);
  }
  await page.goto(base+"/?sample=aeb");
  await at("[data-panel-id]").first().waitFor();
  const panels = await at("[data-panel-id]").evaluateAll(nodes => nodes.map(n=>n.dataset.panelId));
  await at(".xv-look-toggle").click();
  const picker = at("#xv-app-settings select:not([data-extension-skins])");
  for (const [lang, name] of [["fr","Outils"],["de","Werkzeuge"],["en","Tools"],["ja","ツール"]]) {
    await picker.selectOption(lang);
    await at(`[data-shell-menu="${name}"]`).waitFor();
    assert.equal(await picker.inputValue(),lang);
    assert.deepEqual(await at("[data-panel-id]").evaluateAll(nodes => nodes.map(n=>n.dataset.panelId)),panels);
  }
  await page.reload();
  await at('[data-shell-menu="ツール"]').waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem("xv-lang")),"ja");
  assert.deepEqual(errors,[]);
  console.log("OK language links, settings, panel identity and reload");
} finally { await browser.close(); }
