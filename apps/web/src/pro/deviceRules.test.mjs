import test from "node:test";
import assert from "node:assert/strict";
import {fieldsRule,profileRule,saveFieldsRule,saveProfileRule} from "./deviceRules.ts";

const scope = "/fleet/rover";
const panel = "demoCockpit";
const channel = {id: 0, topic: scope + "/vehicle/state", schemaName: "vehicle.State.v1", encoding: "json", paths: ["motion.speed", "lat"]};
const fields = {speed_kph: {topic: channel.topic, schema: channel.schemaName, encoding: "json", path: "motion.speed",
  unit: "km/h", frame: "base_link", clock: "log", scale: 3.6, offset: 0}};
const storage = new Map();
Object.defineProperty(globalThis, "localStorage", {configurable: true, value: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
}});

test("profile and field rules travel across channel IDs while respecting device, panel and schema identity", () => {
  assert.equal(saveProfileRule(scope,[channel],"vehicle"),true);
  assert.equal(saveFieldsRule(scope,panel,[channel],fields),true);
  const recording = [{...channel,id:25,paths:[...channel.paths].reverse()}];
  assert.equal(profileRule(scope,recording).value,"vehicle");
  assert.deepEqual(fieldsRule(scope,panel,recording),{status:"match",fields});
  assert.equal(fieldsRule(scope,"demoWheels",recording).status,"missing");
  assert.equal(fieldsRule("/fleet/another",panel,recording).status,"missing");
  for(const changed of [
    [{...channel,schemaName:"vehicle.State.v2"}],
    [{...channel,paths:["lat"]}],
    [channel,{...channel,id:1}],
  ]) {
    assert.equal(profileRule(scope,changed).status,"stale");
    assert.equal(fieldsRule(scope,panel,changed).status,"stale");
  }
  assert.equal(saveFieldsRule(scope,panel,[channel,{...channel,id:1}],fields),false);
  assert.equal(saveFieldsRule(scope,panel,[{...channel,paths:undefined}],fields),false);
  assert.equal(saveFieldsRule(scope,panel,[channel]),true);
  assert.equal(saveProfileRule(scope,[channel]),true);
  assert.equal(fieldsRule(scope,panel,[channel]).status,"missing");
  assert.equal(profileRule(scope,[channel]).status,"missing");
});
