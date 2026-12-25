import test from "node:test";
import assert from "node:assert/strict";
import { beamScan, fix, footprint, mission, offset, sticks, velocity, windTo } from "./navigation.ts";
import { moments, sample } from "./samples.ts";

const near = (n, expected, tol = 1e-6) => assert.ok(Math.abs(n - expected) <= tol, n + " vs " + expected);

// The same local projection used for map overlays should reproduce speed and
// course from successive fixes, including the return through north at 360°.
function survey(id) {
  const hz = 20;
  const frames = Array.from({ length: 30 * hz + 1 }, (_, i) => sample(id, i / hz));
  const origin = fix(frames[0]);
  for (const [i, frame] of frames.entries()) {
    near(offset(origin, fix(frame))[0], frame.cross_track_m, 0.0001);
    assert.ok(frame.motors.every(m => m.command >= 0 && m.command <= 100 && m.rpm > 0));
    assert.ok(sticks(frame, {}).values.every(v => Math.abs(v) <= 1));
    if (i === 0 || i === frames.length - 1) continue;
    const [dx, dy] = offset(fix(frames[i - 1]), fix(frames[i + 1]));
    const [ve, vn] = velocity(frame);
    near(dx * hz / 2, ve, 0.0005);
    near(dy * hz / 2, vn, 0.0005);
  }
  return frames;
}

test("a westerly gust moves the survey east, with roll and motor corrections back onto the planned route", () => {
  assert.deepEqual(moments["gust-flight"], [7, 15, 23]);
  const frames = survey("gust-flight");
  const [start, peak, end] = moments["gust-flight"].map(t => frames[t * 20]);
  assert.equal(start.mode, "MISSION");
  assert.equal(peak.mode, "POSCTL");
  assert.equal(end.mode, "MISSION");
  assert.equal(start.cross_track_m, 0);
  assert.equal(end.cross_track_m, 0);
  assert.equal(peak.cross_track_m, 8);
  assert.equal(peak.cross_track_m, Math.max(...frames.map(f => f.cross_track_m)));
  near(windTo(peak)[0], 12);
  assert.ok(velocity(frames[12 * 20])[0] > 0);
  assert.ok(velocity(frames[18 * 20])[0] < 0);
  assert.ok(sticks(peak, {}).axes[2] < 0 && peak.roll_deg < 0);
  assert.ok(peak.motors[0].rpm < peak.motors[1].rpm && peak.motors[2].rpm < peak.motors[3].rpm);
  near(peak.target_alt_m - peak.altitude_m, 1.6);
  near(end.target_alt_m, end.altitude_m);
  const route = mission(peak);
  assert.equal(route.points.length, 6);
  for (const waypoint of route.points) near(offset(route.origin, waypoint)[0], 0);
  for (const f of frames) {
    assert.equal(footprint(f).points.length, 4);
    near(f.gimbal_roll_deg, -f.roll_deg);
    near(f.apparent_wind_mps, Math.hypot(velocity(f)[0] - f.wind_mps, velocity(f)[1]));
  }
});

test("shoal speed and differential drive follow the track, while beam peaks follow the transducer depth", () => {
  assert.deepEqual(moments.shoal, [9, 15, 24]);
  const frames = survey("shoal");
  const [approach, shoal, exit] = moments.shoal.map(t => frames[t * 20]);
  assert.ok(approach.groundspeed_mps < 4 && approach.groundspeed_mps > shoal.groundspeed_mps);
  near(shoal.groundspeed_mps, 1.2);
  near(shoal.depth_m, 1.8);
  assert.equal(shoal.depth_m, Math.min(...frames.map(f => f.depth_m)));
  assert.ok(shoal.port_rpm < approach.port_rpm && shoal.starboard_rpm < approach.starboard_rpm);
  near(exit.groundspeed_mps, 4);
  assert.ok(exit.depth_m > approach.depth_m);
  for (const f of frames) {
    assert.equal(f.depth_ref, "transducer");
    assert.equal(f.depth_valid, true);
    assert.equal(f.motors[0].rpm, f.port_rpm);
    assert.equal(f.motors[1].rpm, f.starboard_rpm);
    near((f.port_rpm - f.starboard_rpm) / 18, f.turn_dps, 1 / 18);
    const scan = beamScan(f);
    assert.equal(scan.beams.length, 9);
    assert.deepEqual(scan.beams[4].echo, f.sonar);
    for (const { start, end, echo } of scan.beams) {
      assert.ok(echo.every(v => v >= 0 && v <= 1));
      const angle = (start + end) * Math.PI / 360;
      const peak = echo.indexOf(Math.max(...echo)) * scan.spacing;
      near(peak * (Math.cos(angle) - 0.13 * Math.sin(angle)), f.depth_m, scan.spacing);
    }
  }
});
