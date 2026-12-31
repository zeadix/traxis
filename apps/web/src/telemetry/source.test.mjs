import test from "node:test";
import assert from "node:assert/strict";
import { demoEntry, demoIds, demoInner, demos, instruments, migrateDemoGrid, originalIds } from "./projects.ts";
import { sampleTime, tmAdvance, tmCanValues, tmD, tmDefs, tmDefsEn, tmModel } from "./model.ts";
import { createTelemetrySource } from "./source.ts";
import { getLang, setLang } from "../i18n.ts";

const open = id => createTelemetrySource("/samples/" + id, new AbortController().signal);
const read = (ds, topic, t) => JSON.parse(ds.ros_decode_message(ds.channelIdOf(topic), Math.round(t * 1e9)));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + " ≠ " + b);

test("all sample layouts inherit the grid default, including cached presets at every breakpoint", () => {
  for (const id of demoIds) {
    const channels = [{id:0, topic:"/"+id+"/state"}];
    for (const index of demos[id].layouts.keys()) {
      const layoutEntry = demoEntry(id, index);
      for (const compact of [false, true, "side"]) {
        const inner = demoInner(id, index, channels, compact);
        assert.deepEqual(inner.windows.scene3d.settings.visibility, {car:false}, layoutEntry);
        const saved = {layoutEntry, inner:structuredClone(inner), timeline:{loop:[1,2]}};
        saved.inner.windows.scene3d.settings.visibility.grid = false;
        const upgraded = migrateDemoGrid(id, channels, saved);
        assert.deepEqual(upgraded, {...saved, inner}, layoutEntry);
        assert.equal(saved.inner.windows.scene3d.settings.visibility.grid, false);
        assert.equal(migrateDemoGrid(id, channels, upgraded), upgraded);
      }
    }
  }
});

test("cached personal layouts and explicit grid choices survive the preset upgrade", () => {
  const inner = demoInner("aeb", 0, []);
  const saved = {layoutEntry:demoEntry("aeb", 0), inner};
  const visibility = inner.windows.scene3d.settings.visibility;
  visibility.grid = false;
  for (const override of [{layoutEntry:"local:AEB"}, {layoutEntry:undefined}, {layoutEntry:demoEntry("omni",0)},
    {desk:"engineering"}, {extraWorkspaces:{second:null}}]) {
    const custom = {...saved, ...override};
    assert.equal(migrateDemoGrid("aeb", [], custom), custom);
  }
  inner.windows.scene3d.title = "My camera";
  assert.equal(migrateDemoGrid("aeb", [], saved), saved);
  delete inner.windows.scene3d.title;
  visibility.lines = true;
  assert.equal(migrateDemoGrid("aeb", [], saved), saved);
  delete inner.windows.scene3d;
  assert.equal(migrateDemoGrid("aeb", [], saved), saved);
});

test("original projects supply both layouts with playable JSON channels and exact sample bounds", async () => {
  const counts = {aeb: 5, regen: 4, force: 3, can: 6, omni: 3, steering: 4, motorcycle: 3};
  assert.equal(originalIds.length, 7);
  for (const id of originalIds) {
    const ds = await open(id);
    assert.equal(ds.info.startNs, 0);
    assert.equal(ds.info.endNs, 30e9);
    assert.equal(ds.info.channelCount, counts[id]);
    const channels = JSON.parse(ds.channels_json());
    const scene = channels.find(c => c.topic === "/"+id+"/state");
    assert.deepEqual(channels.filter(c => c.recommendedPanel === "scene3d"),[scene],id);
    assert.equal(scene.count, 1501);
    const frame = read(ds, scene.topic, 12.499);
    assert.equal(frame.t, 12_480_000_000);
    assert.equal(frame.value.deviceType,id);
    assert.equal(frame.value.synthetic,true);
    assert.equal(frame.value.frame_id,id==="force"?"base_link":"odom");
    assert.equal(channels.reduce((sum, c) => sum + c.count, 0), ds.info.messageCount);
    assert.equal(demos[id].layouts.length, 2);
    for (const index of [0, 1]) {
      const {windows} = demoInner(id, index, channels);
      assert.ok(windows.scene3d);
      const control = id==="force" ? "demoArm" : id==="omni" ? "demoChassis" : "demoCockpit";
      assert.ok(windows[control],id+" control, layout "+index);
      if(id==="motorcycle")assert.equal(windows.demoCockpit.settings.steeringControl,"handlebar");
      if(id==="can" || id==="regen")assert.equal(windows.demoCockpit.settings.steeringFocus,true);
      for(const mode of [true,"side"]){
        const [scene,tabs]=demoInner(id,index,channels,mode).tree.children;
        assert.equal(scene,"scene3d");
        assert.equal(tabs.tabs[tabs.activeTabIndex],control,id+" compact "+index);
        assert.equal(new Set(tabs.tabs).size,Object.keys(windows).length-1);
      }
      for (const panel of Object.values(windows)) {
        if (panel.type==="scene3d") {
          assert.deepEqual(panel.settings.sceneChannels,[scene.id]);
          assert.equal(panel.settings.visibility.car,false);
          continue;
        }
        if(panel.type==="plot"){
          assert.equal(panel.bindId,scene.id);
          assert.deepEqual(panel.settings.series.map(s=>s.path),["lean_deg","steering_deg"]);
          assert.ok(panel.settings.series.every(s=>scene.paths.includes(s.path)));
          continue;
        }
        const {topic, kind} = instruments.find(spec => spec.type === panel.type);
        assert.equal(panel.bindId, ds.channelIdOf(topic));
        for (const [t] of demos[id].moments) {
          const sample = read(ds, topic, t);
          assert.ok(sample.size > 0);
          assert.ok(sample.t <= Math.round(t * 1e9));
          if (topic !== "/can/rx") assert.equal(sample.t, Math.round(sampleTime(t, kind) * 1e9));
          if (kind===0) {
            const pose=read(ds,scene.topic,t).value;
            near(sample.value.speed_kph,pose.speed_mps*3.6);
            near(sample.value.steering_deg*tmD,pose.tire_rad*(id==="motorcycle"?1:14.8));
          }
        }
      }
    }
    for (const channel of channels) {
      assert.equal(channel.encoding, "json");
      assert.equal(ds.latest_log_time(channel.id, 30e9), 30e9);
      assert.equal(ds.latest_log_time(channel.id, -1), -1);
      assert.equal(ds.raw_message(channel.id, -1), "");
      assert.equal(read(ds, channel.topic, -.1).value, null);
      assert.equal(ds.latest_log_time(channel.id, 0), 0);
      const missing = JSON.parse(ds.numeric_series(channel.id, 1e9, 5e9, "unknown", ""));
      assert.deepEqual(missing.values, []);
      for (const path of channel.paths) {
        const points = JSON.parse(ds.numeric_series(channel.id, 0, 0, path, ""));
        assert.ok(points.count >= 1, channel.topic + " " + path);
        assert.ok(points.values.every(Number.isFinite));
      }
    }
  }
});

test("traffic samples expose consistent control, braking and door state across backwards seeks", async () => {
  const ds = await open("aeb");
  const stopped = read(ds, "/aeb/state", 24).value;
  assert.equal(stopped.door_open,true);
  assert.deepEqual(stopped.position_m,read(ds,"/aeb/state",22).value.position_m);
  assert.deepEqual(stopped.wheel_rad,read(ds,"/aeb/state",22).value.wheel_rad);
  assert.equal(read(ds, "/aeb/state", 18.18).value.aeb_active,false);
  assert.equal(read(ds, "/aeb/state", 18.2).value.aeb_active,true);
  assert.equal(read(ds, "/vehicle/wheels", 24).value.door_open, true);
  const state = read(ds, "/vehicle/state", 19.6);
  const motion = read(ds, "/aeb/state", 19.6).value;
  near(motion.speed_mps,state.value.speed_kph/3.6);
  near(motion.tire_rad,read(ds, "/vehicle/wheels", 19.6).value.tire_angle_rad);
  near(motion.brake_pct,state.value.brake_pct);
  assert.equal(state.value.brake_pct, read(ds, "/vehicle/control", 19.6).value.brake_pct);
  assert.equal(read(ds, "/vehicle/adas", 19.6).value.aeb, "Braking");
  assert.equal(state.value.throttle_pct, 0);
  assert.ok(state.value.brake_pct > 80);
  assert.equal(read(ds, "/vehicle/wheels", 19.6).value.door_open, false);
  assert.equal(sampleTime(.58, 0), .58);
  assert.equal(sampleTime(.579999999, 0), .56);
  assert.equal(read(ds, "/vehicle/state", .579999999).t, 560_000_000);
  const channel = ds.channelIdOf("/vehicle/state");
  const raw = JSON.parse(ds.raw_message(channel, 19.6e9));
  assert.deepEqual(JSON.parse(atob(raw.base64)), state.value);
});

test("battery current agrees with power, all cells have plotted temperature and voltage", async () => {
  const ds = await open("regen");
  near(read(ds,"/regen/state",13.68).value.power_kw,read(ds,"/vehicle/motor",13.65).value.output_kw);
  const channel = ds.channelIdOf("/battery_state");
  for (const t of [13.6, 19.8]) {
    const b = read(ds, "/battery_state", t).value;
    assert.equal(b.cell_voltage.length, 96);
    assert.equal(b.cell_temperature.length, 96);
    near(b.voltage, b.cell_voltage.reduce((a, v) => a + v, 0));
    near(b.power_kw, -b.voltage * b.current / 1000);
    near(read(ds, "/vehicle/motor", t).value.output_kw, b.power_kw);
    assert.equal(b.current > 0, t === 19.8);
    const cell = JSON.parse(ds.numeric_series(channel, t * 1e9, t * 1e9, "cell_voltage.71", ""));
    assert.deepEqual(cell.values, [b.cell_voltage[71]]);
  }
});

test("CAN words are byte-accurate, ordered and emitted at each frame's declared frequency", async () => {
  const ds = await open("can");
  const messages = JSON.parse(ds.query_messages(ds.channelIdOf("/can/rx"), 0, 30e9, "", 5000)).messages;
  const seen = new Map();
  let previous = -1;
  for (const {t, value: {id, dlc, data}} of messages) {
    assert.ok(t >= previous);
    previous = t;
    const frame = tmDefs.findIndex(([hex]) => parseInt(hex, 16) === id);
    assert.ok(frame >= 0);
    assert.equal(dlc, 8);
    assert.equal(data.length, 8);
    assert.ok(data.every(x => Number.isInteger(x) && x >= 0 && x <= 255));
    const words = tmCanValues(tmModel(t / 1e9), frame);
    words.forEach((v, i) => assert.equal(data[i * 2] + 256 * data[i * 2 + 1], v));
    assert.equal(t, (seen.get(id) ?? 0) * (1e9 / tmDefs[frame][2]));
    assert.equal(sampleTime(t / 1e9, 12, frame), t / 1e9);
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  for (const [i, [hex, , hz, fields]] of tmDefs.entries()) {
    assert.equal(seen.get(parseInt(hex, 16)), 30 * hz + 1);
    assert.deepEqual(tmDefsEn[i][3].map(f => f.slice(1)), fields.map(f => f.slice(1)));
  }
});

test("joint feedback uses radians and odometry follows the same integrated path as the instrument", async () => {
  const arm = await open("force");
  const sample = tmModel(12.48);
  const joint = read(arm, "/joint_states", sample.t).value;
  const tool = read(arm,"/force/state",sample.t).value;
  assert.deepEqual(tool.joint_rad,joint.position);
  assert.deepEqual([...tool.force_n,...tool.torque_nm],sample.forces);
  sample.joints.forEach((angle, index) => {
    near(joint.position[index], angle * tmD);
    near(joint.velocity[index], sample.jVel[index] * tmD);
    near(joint.effort[index], sample.jLoad[index]);
  });
  near(read(arm, "/robot/wrench", sample.t).value.wrench.force.z, sample.forces[2]);
  const omni = await open("omni");
  let pose = {x: 0, y: 0, a: 0};
  for (let n = 1; n <= 50; n++) pose = tmAdvance(pose, tmModel(n / 50));
  const odom = read(omni, "/robot/odom", 1).value.pose.pose;
  const base = read(omni, "/omni/state", 1).value;
  assert.deepEqual(base.position_m,[pose.x,pose.y,0]);
  near(base.yaw_rad,pose.a);
  near(odom.position.x, pose.x);
  near(odom.position.y, pose.y);
  near(odom.orientation.z, Math.sin(pose.a / 2));
  const q = read(omni, "/imu/data", 1).value.orientation;
  near(Math.hypot(q.x, q.y, q.z, q.w), 1);
  near(Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y ** 2 + q.z ** 2)), pose.a);
});

test("a cancelled or invalid open cannot publish partially generated channels", async t => {
  const initial=getLang();
  t.after(()=>setLang(initial));
  setLang("zh");
  await assert.rejects(open("missing"), /未找到此信号示例/);
  await assert.rejects(open("aeb?other=1"), /未找到此信号示例/);
  setLang("en");
  await assert.rejects(open("missing"), /Unknown telemetry/);
  await assert.rejects(open("aeb?other=1"), /Unknown telemetry/);
  const ctl = new AbortController();
  const pending = createTelemetrySource("/samples/can", ctl.signal);
  ctl.abort();
  await assert.rejects(pending, {name: "AbortError"});
  await assert.rejects(createTelemetrySource("/samples/force", ctl.signal), {name: "AbortError"});
  const next = await open("steering");
  assert.equal(next.channelIdOf("/can/rx"), null);
  assert.equal(next.channel_count(), 4);
});
