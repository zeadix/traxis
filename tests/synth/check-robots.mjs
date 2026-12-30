// Run with node tests/synth/check-robots.mjs. Read the public packages using the same
// WASM decoder as the viewer. Requires no additional generator or Python dependencies.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initSync, XvpPackage } from "../../apps/web/src/wasm-pkg/xv_wasm.js";

const read = path => readFileSync(new URL("../../apps/web/" + path, import.meta.url));
initSync({ module: read("src/wasm-pkg/xv_wasm_bg.wasm") });

const review = process.argv.includes("--review");
for (const sample of ["amr", "arm", "grasp", "humanoid"]) {
  const upgraded = review && ["amr","arm"].includes(sample);
  const file = path => read((upgraded?".dev-samples/robot-review":"public")+"/samples/" + sample + "/" + path);
  const pkg = new XvpPackage(file("index.bin"));
  try {
    pkg.load_manifest(file("manifest.json"));
    for (const path of JSON.parse(pkg.pack_paths_json())) pkg.add_pack(path, file(path));
    const channels = new Map(JSON.parse(pkg.channels_json()).map(c => [c.topic, c]));
    const t = sec => pkg.start_time_ns() + sec * 1e9;
    assert.equal(pkg.end_time_ns(), t(16));
    const get = (topic, sec) => {
      const ch = channels.get(topic);
      assert.ok(ch, sample + " missing " + topic);
      return ch.encoding === "json"
        ? JSON.parse(new TextDecoder().decode(pkg.raw_message_bytes(ch.id, t(sec))))
        : JSON.parse(pkg.ros_decode_message(ch.id, t(sec))).value;
    };
    assert.equal(get("/robot_description", 0).data, file("robot.urdf").toString("utf8"));
    const ids = Uint16Array.from(["/tf", "/tf_static"], topic => channels.get(topic).id);
    const names = get("/joint_states", 0).name;
    const xyz = p => [p.x, p.y, p.z];
    // Read out of order to check the pose after a backwards seek, including one-shot /tf_static.
    for (const sec of [0, 4, 16, 2.5, 6, 12, 1, 8, 13]) {
      const feedback = get("/joint_states", sec);
      const command = get("/joint_commands", sec);
      assert.deepEqual(feedback.name, names);
      assert.deepEqual(command.name, names);
      assert.equal(feedback.header.stamp.sec * 1e9 + feedback.header.stamp.nanosec, t(sec));
      if (upgraded && sample==="arm" && sec===12) {
        const event=get("/arm/tracking",sec);
        const pan=names.indexOf("shoulder_pan");
        assert.equal(event.feedback_rad,feedback.position[pan]);
        assert.equal(event.target_rad,command.position[pan]);
        assert.equal(event.error_rad,event.feedback_rad-event.target_rad);
        assert.ok(event.warning && event.error_rad>.46 && event.lead_ms===340);
      } else if (sec < 16) {
        assert.deepEqual(command.position, get("/joint_states", sec + .1).position);
        if(upgraded && sample==="arm")assert.equal(get("/arm/tracking",sec).warning,false);
      }
      for (const key of ["position", "velocity", "effort"]) {
        assert.equal(feedback[key].length, names.length);
        assert.ok(feedback[key].every(Number.isFinite));
      }
      const frames = JSON.parse(pkg.tf_snapshot_multi(ids, t(sec), "map", 4)).frames;
      const samePosition = (link, point) => {
        const actual = frames[link]?.mat4.slice(12, 15);
        assert.ok(actual, sample + " missing " + link);
        assert.ok(xyz(point).every((v, i) => Math.abs(v - actual[i]) < 1e-6), sample + " " + link);
      };
      if (sample === "amr") {
        const { pose, twist } = get("/odom", sec);
        samePosition("base_link", pose.pose.position);
        if(upgraded && [4,6,8].includes(sec)) {
          const event=get("/amr/tracking",sec);
          const {x,y}=pose.pose.position;
          const plan=get("/plan",sec).poses[sec*4].pose.position;
          assert.ok(Math.abs(Math.hypot(x-plan.x,y-plan.y)-event.deviation_m)<1e-6);
          assert.equal(event.deviation_m,sec===6?.5:0);
          assert.equal(event.avoiding_shelf,sec===6);
          assert.deepEqual(get("/path",sec).poses.at(-1).pose.position,pose.pose.position);
        }
        assert.ok(frames.laser);
        assert.equal(get("/robot/speed", sec).speed_mps, twist.twist.linear.x);
        assert.equal(get("/scan", sec).ranges.length, 360);
        for (const topic of ["/map", "/costmap"]) {
          const { data, info } = get(topic, sec);
          assert.equal(data.length, info.width * info.height);
          assert.ok(data.includes(100) && data.includes(0));
        }
      } else if (sample === "humanoid") {
        const balance = get("/balance", sec);
        for (const side of ["left", "right"]) {
          samePosition(side + "_tool0", get("/" + side + "/tool_pose", sec).pose.position);
          samePosition(side + "_foot", balance[side + "_foot"]);
        }
        assert.ok(balance.left_contact || balance.right_contact);
      } else {
        const point = get("/tool_pose", sec).pose.position;
        samePosition("tool0", point);
        const gripper = get("/gripper", sec);
        assert.equal(gripper.width, 2 * feedback.position[names.indexOf("right_finger_joint")]);
        if (gripper.contact) {
          const block = get("/scene", sec).entities[0].cubes[4];
          samePosition("tool0", block.pose.position);
        }
        if (sample === "grasp") {
          assert.equal(get("/episode", sec).done, sec === 16);
          assert.deepEqual(get("/episode", sec).action, command.position);
        }
      }
    }
    assert.notDeepEqual(get("/joint_states", 0).position, get("/joint_states", 4).position);
    const images = Array.from(channels.values()).filter(c => /\/image(?:\/compressed)?$/.test(c.topic));
    assert.equal(images.length, { amr: 1, arm: 0, grasp: 3, humanoid: 1 }[sample]);
    for (const ch of images) {
      const frame = sec => JSON.parse(pkg.image_message(ch.id, t(sec)));
      const start = frame(0), later = frame(2.4);
      assert.equal(later.t, t(2.4));
      assert.notEqual(start.base64, later.base64);
      assert.equal(later.frameId, get(ch.topic.replace(/\/image.*$/, "/camera_info"), 2.4).header.frame_id);
      if (ch.topic.includes("depth")) assert.equal(start.pixelEncoding, "16UC1");
    }
    console.log("OK", sample, channels.size, "topics,", names.length, "actuated joints,", images.length, "cameras");
  } finally {
    pkg.free();
  }
}
