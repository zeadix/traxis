import assert from "node:assert/strict";
import test from "node:test";
import { distance, phases, readFeet, supportHull } from "./analysis.ts";
import { jointState, moments, sample } from "./samples.ts";

const close = (a, b, tolerance = 2e-5) => assert.ok(Math.abs(a - b) < tolerance, a + " ≠ " + b);

test("sliding payload biases the front left leg and returns without a footstep", () => {
  const [level, shifted, recovered] = moments["quad-load"].map(t => sample("quad-load", t));
  assert.deepEqual(level.feet.map(f => f.forceN), [78.48, 78.48, 78.48, 78.48]);
  assert.deepEqual(level.feet, recovered.feet);
  assert.deepEqual(recovered.center_of_pressure, [0, 0, 0]);
  assert.ok(shifted.left_load_N > shifted.right_load_N);
  assert.ok(shifted.feet[0].forceN > 109 && shifted.feet[3].forceN < 53);
  const feedback = jointState(shifted), target = jointState(shifted, true);
  const knee = feedback.name.indexOf("FL_knee");
  assert.ok(Math.abs(feedback.position[knee] - target.position[knee]) > .2);
  assert.deepEqual(jointState(recovered).position, jointState(recovered, true).position);
});

test("biped moments alternate between double support and opposite foot swings", () => {
  const [both, right, left] = moments.biped.map(t => sample("biped", t));
  assert.deepEqual([both.left_force, both.right_force], [107.91, 107.91]);
  assert.deepEqual([right.left_force, right.right_force], [0, 215.82]);
  assert.deepEqual([left.left_force, left.right_force], [215.82, 0]);
  assert.equal(right.feet[0].position[2], .092);
  assert.equal(left.feet[1].position[2], .092);
  assert.ok(right.center_of_mass[1] < 0 && left.center_of_mass[1] > 0);
  assert.deepEqual(right.center_of_pressure, right.feet[1].position);
  assert.deepEqual(left.center_of_pressure, left.feet[0].position);
  assert.deepEqual(jointState(left).name, ["L_hip", "L_knee", "R_hip", "R_knee"]);
});

for (const id of ["quad-load", "biped"]) {
  test(id + " preserves limb lengths, planted feet and ground reaction moments over all 3001 frames", () => {
    const biped = id === "biped", link = biped ? .36 : .235;
    const history = [];
    let previous;
    for (let tick = 0; tick <= 3000; tick++) {
      const t = tick / 100, data = sample(id, t);
      const feet = readFeet(data);
      assert.equal(feet.length, biped ? 2 : 4);
      const weight = feet.reduce((sum, f) => sum + f.force, 0);
      close(weight, (biped ? 22 : 32) * 9.81, .002);
      for (const axis of [0, 1]) {
        const moment = feet.reduce((sum, f) => sum + f.position[axis] * f.force, 0);
        close(data.center_of_pressure[axis], moment / weight);
      }
      assert.equal(supportHull(feet).length, feet.filter(f => f.contact).length);
      feet.forEach((foot, i) => {
        close(distance(foot.hip, foot.knee), link);
        close(distance(foot.knee, foot.position), link);
        assert.equal(foot.contact, foot.position[2] === 0);
        if (foot.contact && previous?.[i].contact) assert.deepEqual(foot.position, previous[i].position);
        if (biped) {
          close(distance(data.shoulders[i], data.elbows[i]), .235);
          close(distance(data.elbows[i], data.wrists[i]), .21);
          assert.ok(foot.knee[0] > (foot.hip[0] + foot.position[0]) / 2);
        } else {
          assert.equal(foot.contact, true);
          assert.deepEqual(data.center_of_mass.slice(0, 2), data.center_of_pressure.slice(0, 2));
        }
      });
      assert.ok(jointState(data, true).position.every(Number.isFinite));
      assert.ok(data.motors.every(m => Number.isFinite(m.rpm) && Number.isFinite(m.effort)));
      previous = feet;
      history.push({ t, data });
    }
    for (const row of phases(history, {})) {
      assert.equal(row.landings.length, biped ? 13 : 0);
      assert.ok(row.landings.every(event => event.delay === 0 && event.error < .007));
    }
  });
}
