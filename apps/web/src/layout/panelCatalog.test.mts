import test from "node:test";
import assert from "node:assert/strict";
import { STRINGS } from "../i18n.ts";
import { proLabels, proLibrary } from "../pro/catalog.ts";
import { instruments, instrumentLabels } from "../telemetry/projects.ts";
import { catalogEntry, groupPanels, robotSections, type Category } from "./panelCatalog.ts";

const titles = { ...instrumentLabels, ...proLabels, joints: "panel.joints", episode: "panel.episode" };
const rows = [...instruments, ...proLibrary, { type: "joints", icon: "sliders" }, { type: "episode", icon: "plan" }]
  .map(panel => {
    const item = catalogEntry(panel, titles[panel.type]);
    return { ...item, key: panel.type, label: STRINGS.en[item.title] };
  });

test("shared panels precede device categories, even in mixed searches with pins and extensions", () => {
  const order: Category[] = [
    "vision", "space", "signal", "can", "message", "review", "extensions",
    "vehicle", "robot", "air", "marine", "energy", "control",
  ];
  const entries = [...order, "vehicle" as const].map((group, i) => ({
    key: String(i), label: group, group, keywords: "状态 Status",
    section: group === "robot" ? "motion" as const : undefined,
  })).reverse();
  for (const query of ["", "状态", "  sTATus  "]) {
    const groups = groupPanels(entries, [entries[0].key], query);
    assert.deepEqual(groups.map(group => group.key), ["pinned", ...order]);
    assert.equal(groups.flatMap(group => group.rows).length, entries.length);
  }
});

test("device priority cannot change domain order or split robotics across groups", () => {
  const groups = groupPanels(rows.toReversed(), [], "");
  assert.deepEqual(groups.map(g => g.key), [
    "signal", "can", "review", "vehicle", "robot", "air", "marine", "energy", "control",
  ]);
  const robot = groups.find(group => group.key === "robot");
  assert.deepEqual(robot.sections.map(s => s.id), Object.keys(robotSections));
  assert.deepEqual(robot.sections.flatMap(s => s.rows).map(r => r.key).sort(), robot.rows.map(r => r.key).sort());
  assert.deepEqual(groups.flatMap(g => g.rows).map(r => r.key).sort(), rows.map(r => r.key).sort());
  assert.deepEqual(groups.find(g => g.key === "control").rows.map(r => r.key), ["proC4", "proC3"]);
  assert.ok(groups.find(g => g.key === "energy").rows.some(r => r.key === "proC2"));
  assert.equal(groups.find(g => g.key === "review").rows[0].key, "proC1");
});

test("search retains aliases, topics and the original section of pinned items", () => {
  const find = (query: string) => groupPanels(rows, ["proR1", "gone"], query);
  const ids = (query: string) => find(query).flatMap(g => g.rows.map(r => r.key));
  assert.deepEqual(ids("  /IMU/data  "), ["demoImu"]);
  assert.deepEqual(ids("  gaIt   TiMing "), ["proR2"]);
  assert.deepEqual(ids("方向盘"),["demoCockpit"]);
  assert.deepEqual(ids("  steering WHEEL "),["demoCockpit"]);
  assert.deepEqual(ids("  AMR  "), ["demoChassis", "demoPath", "demoVelocity"]);
  assert.deepEqual(ids("quadruped"), ["proR1", "proR2", "proR3", "proR4", "proR5"]);
  for (const query of ["汽车", "车辆", "Automotive", "Vehicles", "Vehicle and control"]) {
    assert.deepEqual(ids(query), ["demoCockpit", "demoWheels", "demoTracking", "demoAssist"]);
  }
  const legs = find(STRINGS.zh["ux.legs"]);
  assert.deepEqual(legs.map(g => g.key), ["pinned", "robot"]);
  assert.deepEqual(legs[1].sections.map(s => s.id), ["legs"]);
  assert.equal(legs[1].rows.length, 4);
  assert.deepEqual(find("does-not-exist"), []);
  assert.deepEqual(groupPanels([], ["proR1"], ""), []);
});
