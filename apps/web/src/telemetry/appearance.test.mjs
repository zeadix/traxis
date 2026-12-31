import assert from "node:assert/strict";
import test from "node:test";
import { appearanceChoices, hasAppearance, readAppearance } from "./appearance.ts";
import words from "./words.json" with { type: "json" };

const defaults = { speedometer: "dial", steeringControl: "round", vehicleModel: "sedan" };

test("older layouts and unrecognized options keep the original instruments", () => {
  assert.deepEqual(readAppearance(), defaults);
  assert.deepEqual(readAppearance({}), defaults);
  assert.deepEqual(readAppearance({steeringFocus:"false"}), defaults);
  assert.deepEqual(readAppearance({steeringFocus:true}), {...defaults,steeringFocus:true});
  assert.deepEqual(readAppearance({ speedometer: "handlebar", steeringControl: 3, vehicleModel: null }), defaults);
  const saved = Object.freeze({ vehicleModel: "unknown", steeringControl: "square", speedometer: "digital" });
  assert.deepEqual(readAppearance(saved), { ...saved, vehicleModel: "sedan" });
  assert.equal(hasAppearance("demoCockpit"), true);
  assert.equal(hasAppearance("demoWheels"), true);
  assert.equal(hasAppearance("demoGauges"), false);
});

test("each individual choice round trips independently and has both labels", () => {
  for (const [key, choices] of Object.entries(appearanceChoices)) {
    for (const choice of choices) {
      const settings = { [key]: choice };
      assert.deepEqual(readAppearance(JSON.parse(JSON.stringify(settings))), { ...defaults, ...settings });
      for (const label of [key, choice]) {
        assert.ok(words[label][0].trim());
        assert.ok(words[label][1].trim());
      }
    }
  }
});
