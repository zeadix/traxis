import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { applySkin, getSkin, hexToRgb01, initSkin, setSkin, SKINS, subscribeTheme } from "./theme.ts";

function mockSkinPreferences(t: TestContext) {
  const initial = getSkin();
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  const location = { search: "" };
  const dataset = { skin: "", theme: "dark" };
  const globals = { localStorage: storage, window: { location }, document: { documentElement: { dataset } } };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.after(() => { applySkin(initial); });
  return { values, storage, location, dataset };
}

test("Studio is the fresh-profile default and saved or linked skins take precedence", t => {
  const { values, location, dataset } = mockSkinPreferences(t);
  assert.deepEqual(SKINS, ["studio", "cloud", "paper", "cockpit"]);
  assert.equal(initSkin(), "studio");
  assert.deepEqual(dataset, { skin: "studio", theme: "dark" });
  assert.equal(values.size, 0);
  values.set("xv-skin", "air");
  assert.equal(initSkin(), "cloud");
  assert.equal(values.get("xv-skin"), "cloud");
  for (const skin of [...SKINS, "signal-lab.ocean"]) {
    setSkin(skin);
    assert.equal(initSkin(), skin);
    assert.deepEqual(dataset, { skin, theme: "dark" });
  }
  setSkin("paper");
  for (const [query, skin] of [["air", "cloud"], ["studio", "studio"], ["unknown", "paper"]]) {
    location.search = "?skin=" + query;
    assert.equal(initSkin(), skin);
    assert.equal(values.get("xv-skin"), "paper");
  }
});

test("bad skin IDs are ignored and storage failure does not prevent switching or unsubscribing", t => {
  const { storage, values, dataset } = mockSkinPreferences(t);
  setSkin("paper");
  const changes: string[] = [];
  const unsubscribe = subscribeTheme(() => changes.push(getSkin()));
  t.after(unsubscribe);
  setSkin("invalid");
  assert.equal(values.get("xv-skin"), "paper");
  assert.equal(dataset.skin, "paper");
  storage.setItem = () => { throw Error("storage unavailable"); };
  setSkin("studio");
  assert.equal(dataset.skin, "studio");
  unsubscribe();
  setSkin("cockpit");
  assert.deepEqual(changes, ["studio"]);
  storage.getItem = () => { throw Error("storage unavailable"); };
  assert.equal(initSkin(), "studio");
});

test("canvas colors keep the same brightness after CSS hex minification", () => {
  assert.deepEqual(hexToRgb01("#fff"), { r: 1, g: 1, b: 1, a: 1 });
  assert.deepEqual(hexToRgb01(" #aB2 "), hexToRgb01("#aabb22"));
  assert.deepEqual(hexToRgb01("#344355"), { r: 52 / 255, g: 67 / 255, b: 85 / 255, a: 1 });
  for (const value of ["", "#zzf", "#abcg", "#ffffff00"]) {
    assert.deepEqual(hexToRgb01(value), { r: 0.05, g: 0.06, b: 0.08, a: 1 });
  }
});
