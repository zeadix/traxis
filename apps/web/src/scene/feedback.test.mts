import test from "node:test";
import assert from "node:assert/strict";
import { getLang, setLang, t } from "../i18n.ts";
import { CloudImportError, importCloud } from "./cloudTools.ts";
import { visualFeedback } from "./feedback.ts";

test("Visual panel diagnostics switch language and preserve source identifiers", context => {
  const initial=getLang();
  context.after(()=>setLang(initial));
  // These inputs reproduce the original messages returned by the WASM reader.
  const roots='检测到多个根 ["left", "right"]，取 left', frame="fixed frame base_link 不在 TF 树中";
  const missing="该时刻之前无消息", encoding="不支持的像素编码：bayerTest";
  setLang("en");
  assert.equal(visualFeedback(missing),"No message at or before this time");
  assert.match(visualFeedback(roots),/multiple root frames .*right.*Using left/);
  assert.equal(visualFeedback(frame),"fixed frame base_link is not in the TF tree");
  assert.equal(visualFeedback(encoding),"Unsupported pixel encoding · bayerTest");
  assert.equal(visualFeedback("unknown /robot/a"),"unknown /robot/a");
  assert.equal(visualFeedback(""),"");
  setLang("zh");
  assert.equal(visualFeedback(missing),missing);
  assert.match(visualFeedback(frame),/固定坐标系 base_link/);
  assert.match(visualFeedback(encoding),/像素编码.*bayerTest/);
  assert.match(visualFeedback("Image exceeds 32 megapixels"),/3200/);
  assert.match(visualFeedback("Error: Unsupported live image"),/实时图像/);
  assert.match(visualFeedback("EncodingError: The source image cannot be decoded."),/无法解码图像/);
});

test("Malformed clouds return a stable diagnostic across UI language changes", context => {
  const initial=getLang();
  context.after(()=>setLang(initial));
  for(const [file,key] of [
    ["invalid","scene3d.cloudFormat"],
    ["FIELDS x y z\nPOINTS 2\nDATA ascii\n1 2 3","scene3d.cloudCount"],
    ["FIELDS x y\nPOINTS 1\nDATA ascii\n1 2","scene3d.cloudFields"],
    ["FIELDS x y z\nPOINTS 1\nDATA ascii\nNaN 0 1","scene3d.cloudEmpty"],
  ]) {
    assert.throws(()=>importCloud(file),(error:unknown)=>{
      assert.ok(error instanceof CloudImportError);
      assert.equal(error.key,key);
      setLang("zh");
      const zh=t(error.key);
      setLang("en");
      assert.notEqual(t(error.key),zh);
      return true;
    });
  }
});
