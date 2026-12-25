import assert from "node:assert/strict";
import test from "node:test";
import {getLang, setLang} from "../i18n.ts";
import {fields} from "./signals.ts";
import {fields as navigation} from "./nav/samples.ts";
import {fields as robot} from "./robot/samples.ts";
import {fieldLabel} from "./fieldLabels.ts";

test("Every mapping target has a translated label in both languages", () => {
  for (const key of new Set(Object.values({...fields,...navigation,...robot}).flat())) {
    assert.match(fieldLabel(key,"zh"), /\p{Script=Han}/u,key);
    assert.match(fieldLabel(key,"en"), /[A-Za-z]/,key);
    assert.doesNotMatch(fieldLabel(key,"en"), /\p{Script=Han}|_/,key);
    assert.notEqual(fieldLabel(key,"en"),key);
  }
});

test("Switching languages changes field labels and preserves unknown paths", t => {
  const original=getLang();
  t.after(()=>setLang(original));
  setLang("zh");
  assert.equal(fieldLabel("left_foot"),"左脚位置");
  setLang("en");
  assert.equal(fieldLabel("left_foot"),"Left foot position");
  for(const key of ["", "left_foot.x", "toString", "custom.path"])assert.equal(fieldLabel(key),key);
});
