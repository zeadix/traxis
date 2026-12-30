import test from "node:test";
import assert from "node:assert/strict";
import { activePackages, dependencyProblem } from "./packageLifecycle.ts";
import { parseExtManifest } from "./manifest.ts";

const manifest = (name, version, dependencies) => ({
  name, version, engines: ">=3.0.0", dependencies,
});
const pkg = (name, version, dependencies) => ({
  manifest: parseExtManifest(manifest(name, version, dependencies)),
  disabled: false,
});

test("validate bounded, unique versioned package dependencies", () => {
  const item = { name: "runner", version: "^1.0.0" };
  assert.deepEqual(pkg("viewer", "1.0.0", [item]).manifest.dependencies, [item]);
  for (const value of [
    null, [item, item], [{ ...item, name: "viewer" }], [{ ...item, url: "https://example.com" }],
    [{ ...item, version: "*" }], [{ ...item, version: "~1.01.0" }], [{ ...item, version: "1.0.0 || ^2.0.0" }],
  ]) {
    assert.throws(() => pkg("viewer", "1.0.0", value), /Invalid package dependenc/);
  }
});

test("activate provider chains in order and suspend consumers when requirements fail", () => {
  const viewer = pkg("viewer", "1.0.0", [{ name: "runner", version: "^1.0.0" }]);
  const runner = pkg("runner", "1.5.0", [{ name: "parser", version: ">=2.0.0" }]);
  const parser = pkg("parser", "2.0.0");
  const active = states => [...activePackages(states).keys()];
  assert.deepEqual(active([viewer, runner, parser]), ["parser", "runner", "viewer"]);
  assert.deepEqual(active([viewer, runner]), []);
  assert.deepEqual(active([viewer, runner, { ...parser, disabled: true }]), []);
  assert.deepEqual(active([viewer, runner, { ...parser, dev: true }]), ["parser"]);
  assert.deepEqual(active([viewer, pkg("runner", "2.0.0"), parser]), ["runner", "parser"]);
  assert.deepEqual(active([viewer, runner, parser]), ["parser", "runner", "viewer"]);
  assert.equal(dependencyProblem(viewer, () => runner), undefined);
  assert.equal(dependencyProblem(viewer, () => undefined)?.name, "runner");
});

test("cyclic packages stay inactive while independent packages continue to load", () => {
  const a = pkg("ext-a", "1.0.0", [{ name: "ext-b", version: "1.0.0" }]);
  const b = pkg("ext-b", "1.0.0", [{ name: "ext-a", version: "1.0.0" }]);
  const c = pkg("ext-c", "1.0.0");
  assert.deepEqual([...activePackages([a, b, c]).keys()], ["ext-c"]);
});
