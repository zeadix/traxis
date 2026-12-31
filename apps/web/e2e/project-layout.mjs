// Exercise the same registry and panel settings as the gallery, without loading a recording.
import { chromium } from "playwright";

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route("**/__blank.html", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto(new URL("/__blank.html", process.env.APP_URL ?? "http://localhost:5183").href);
  await page.evaluate(async () => {
    const { PROJECTS, matchProjects, projectLayout, withProjectLayout, driveInstruments } = await import("/src/layout/layouts.ts");
    const { previewPanels } = await import("/src/layout/previewArt.ts");
    const thumbnail = inner => previewPanels(inner.tree).map(({id,tabs,...rect}) => ({
      ...rect, type:inner.windows[id].type, tabs:tabs.map(key=>inner.windows[key].type),
    }));
    const { defaultOuter, collectIds, plotSeriesOf, sceneChannelsOf } = await import("/src/panels/registry.ts");
    const { restoreBindings } = await import("/src/panels/workbench.ts");
    const json = (id, topic, ...paths) => ({ id, topic, encoding: "json", paths });
    const ros = (id, topic, schemaName) => ({ id, topic, encoding: "cdr", schemaName });
    const check = (ok, reason) => { if (!ok) throw new Error(reason); };
    const equal = (actual, expected, reason) => check(JSON.stringify(actual) === JSON.stringify(expected),
      reason + ": " + JSON.stringify(actual));
    const windows = (layout) => Object.fromEntries(Object.values(layout.windows).map(w => [w.type, w]));
    const make = (project, channels, tracks = []) => windows(projectLayout(project, channels, tracks));
    const top = (project, channels, tracks = []) => {
      const match = matchProjects(channels, tracks)[0];
      check(match.id === project && match.matched === match.total, "Best match for " + project + ": " + JSON.stringify(match));
      return make(project, channels, tracks);
    };

    equal(PROJECTS, ["parking", "perception", "gps", "ros", "amr", "arm", "grasp", "humanoid", "px4", "remote"], "Stable gallery order");
    const blank = [json(80, "/notes", "header.stamp", "id"), json(81, "/gps", "origin.lat", "target.lon"),
      json(82, "/fan", "speed", "mode"), { id: 83, topic: "/camera/image", encoding: "protobuf", schemaName: "foxglove.ImageAnnotations" }];
    const used = new Set();
    for (const channels of [[], blank]) {
      for (const match of matchProjects(channels, [])) {
        const layout = projectLayout(match.id, channels, []);
        equal(thumbnail(match.preview), thumbnail(layout), "Preview matches applied panels, splits and tab stacks");
        check(!match.matched && !match.score, "No automatic match on unrelated data for " + match.id);
        const ids = Object.keys(layout.windows);
        equal([...collectIds(layout.tree)].sort(), ids.sort(), "Desktop leaves match panel IDs");
        for (const key of ids) {
          check(!used.has(key), "Unique panel IDs");
          used.add(key);
          const win = layout.windows[key];
          check(win.bindId === null && match.missing.includes(win.type), "Explicitly unbound " + win.type);
          if (win.type === "plot") equal(plotSeriesOf(win), [], "Prevent implicit size curve");
          if (win.type === "map") check(win.settings.unbound, "Prevent implicit map");
        }
      }
    }

    const vehicle = json(0, "/vehicle/state", "max_speed", "speed_kph", "gear");
    const objects = json(2, "/perception/objects");
    const parking = top("parking", [vehicle, objects], [0, 3]);
    const steering=json(17,"/vehicle/state","speed_kph","steering_deg");
    const older=projectLayout("parking",[vehicle,objects],[0,3]);
    check(!parking.demoCockpit && driveInstruments(older,[vehicle])===older,"Do not fabricate steering");
    check(driveInstruments(older,[steering,{...steering,id:18}])===older,"Never guess duplicate channels");
    const adapted=driveInstruments(older,[steering]);
    check(windows(adapted).demoCockpit.bindId===17 && !windows(older).demoCockpit,"Adapt without mutating package layout");
    check(driveInstruments(adapted,[steering])===adapted,"Do not duplicate the wheel");
    for (const preset of ["gps","perception","parking"]) {
      const wheel=make(preset,[steering]).demoCockpit;
      check(wheel.bindId===17 && wheel.settings?.singleTopic && wheel.settings?.steeringFocus,preset+" steering");
    }
    for(const channel of [
      json(10,"/fleet/A/vehicle/state","steering_deg"),
      json(10,"/vehicle/motion","steering_deg"),
      {...json(10,"/fusion/state","steering_deg"),schemaName:"traxis.demo.StreetState"},
    ]) check(make("parking",[channel]).demoCockpit.bindId===10,"Namespaced and synthetic vehicle states");
    check(!make("parking",[json(10,"/robot/odom","steering_deg")]).demoCockpit,"Do not treat a mobile base as a car");
    equal(plotSeriesOf(parking.plot), [{ channelId: 0, path: "speed_kph", filter: "" }], "Vehicle speed");
    check(parking.scene3d.bindId === objects.id && parking.wall, "Parking camera wall and objects");
    const camera = ros(3, "/camera", "sensor_msgs/msg/CompressedImage");
    top("parking", [vehicle, objects, camera]);

    const scene = top("perception", [
      vehicle, objects, ros(4, "/points", "sensor_msgs/msg/PointCloud2"),
      json(5, "/perception/stats", "objects_total"), ros(6, "/diagnostics", "diagnostic_msgs/msg/DiagnosticArray"),
    ]);
    equal(sceneChannelsOf(scene.scene3d, scene.scene3d.bindId), [2, 4], "Object and cloud layers");
    check(scene.states.bindId === 0 && scene.states.settings.pa === "gear", "State field");
    check(scene.diagnostics.bindId === 6 && plotSeriesOf(scene.plot)[0]?.channelId === 5, "Diagnostics and statistics");

    const fix = ros(7, "/gps/fix", "sensor_msgs/msg/NavSatFix");
    const fused = json(8, "/localization/pose", "lat", "lon", "hdop");
    const error = json(9, "/localization/uncertainty", "pos_std_x", "pos_std_y");
    const gps = top("gps", [...blank, fused, error, fix]);
    check(gps.table.bindId === 8 && gps.map.bindId === 7, "Standard GPS fix and decoded position table");
    equal(gps.map.settings.mapExtra, [{ channel: 8, topic: fused.topic }], "Second GPS source");
    equal(plotSeriesOf(gps.plot).map(s => s.path), error.paths, "Declared positional uncertainties");
    equal(plotSeriesOf(make("gps", [fix]).plot), [], "Do not invent a position error");
    const single = matchProjects([fix], []).find(m => m.id === "gps");
    check(single.missingSecond && single.matched === 2 && single.total === 4, "Report absent comparison source");
    check(make("gps", [fix]).raw.bindId === 7, "Do not parse binary GPS as JSON");

    const scan = ros(10, "/scan", "sensor_msgs/LaserScan");
    const path = ros(11, "/path", "nav_msgs/Path");
    const tf = ros(12, "/tf", "tf2_msgs/msg/TFMessage");
    const robot = top("ros", [path, scan, tf]);
    equal(robot.scene3d.settings.sceneChannels, [10, 11], "Laser and path layers");
    const joints = ros(24, "/joint_states", "sensor_msgs/msg/JointState");
    const cmd = ros(25, "/joint_commands", "sensor_msgs/msg/JointState");
    const pose = ros(26, "/tool_pose", "geometry_msgs/msg/PoseStamped");
    const force = ros(27, "/wrench", "geometry_msgs/msg/WrenchStamped");
    const fk = matchProjects([joints, tf, ros(31, "/robot_description", "std_msgs/msg/String")], [])[0];
    check(fk.id==="arm" && fk.matched===5 && fk.missing.includes("wrench"), "FK covers tool pose and path");
    const arm = top("arm", [cmd, joints, pose, force]);
    check(arm.joints.bindId === 24 && arm.jointplot.bindId === 24, "Command never wins feedback slot");
    check(arm.scene3d.bindId === 24 && !arm.scene3d.settings.visibility.car, "FK without scene messages");
    check(arm.endpose.bindId === pose.id && arm.toolpath.bindId === pose.id, "Pose source shared");
    const { TEMPLATE_DEFS, applyTemplate } = await import("/src/panels/registry.ts");
    const generic = windows(applyTemplate(TEMPLATE_DEFS.find(d => d.id==="ros2"),
      [joints, path, scan, cmd, camera], []).layout.inner);
    equal(generic.scene3d.settings.sceneChannels,[11,10],"Only supported geometry consumes a ROS 3D slot");
    const amr = top("amr", [scan,path,tf,camera,ros(28,"/map","nav_msgs/msg/OccupancyGrid"),
      ros(29,"/odom","nav_msgs/msg/Odometry"),json(30,"/robot/speed","speed_mps")]);
    check(amr.navigation.bindId===28 && amr.raw.bindId===29 && amr.demoChassis.bindId===29,"Grid and odometry");
    const grasp = top("grasp", [cmd,joints,pose,force,camera,json(31,"/episode"),json(32,"/gripper")]);
    check(grasp.gripper.bindId===32 && grasp.episode.bindId===31,"Grasp channels");
    check(arm.joints.settings.jointDiagram==="arm" && grasp.joints.settings.jointDiagram==="arm","Arm diagram and feedback");
    const humanoid = [joints,camera,json(33,"/balance"),json(34,"/right/tool_pose"),json(35,"/left/tool_pose")];
    check(matchProjects(humanoid.filter(c=>c.topic!=="/balance"),[])[0].id!=="humanoid","Dual wrists alone are not human evidence");
    check(top("humanoid", humanoid).joints.settings.jointDiagram==="body","Human rig");
    const tools = Object.values(projectLayout("humanoid", humanoid, []).windows).filter(w=>w.type==="toolpath");
    equal(tools.map(w=>w.bindId),[35,34],"Left and right never swap");
    const noTf = matchProjects([scan], []).find(m => m.id === "ros");
    check(noTf.missingTf && noTf.matched === 2 && noTf.total === 3, "Report absent TF");
    const original = { version: 2, ...defaultOuter(), inner: projectLayout("parking", [], []),
      timeline: { loop: [1, 3] }, outerTree: { type: "split", direction: "column", children: [
        { type: "tabs", tabs: ["settings", "workspace"], activeTabIndex: 0 }, "timeline",
      ] } };
    const before = JSON.stringify(original);
    const applied = withProjectLayout("ros", [scan, tf], [], original);
    equal(JSON.stringify(original), before, "Do not mutate a layout retained for undo");
    equal(applied.timeline, original.timeline, "Preserve timeline preferences");
    equal([...collectIds(applied.outerTree)].sort(), ["settings", "tf", "timeline", "workspace"], "Singleton TF view");
    check(applied.outerTree.children[0].children[0].activeTabIndex === 1, "Reveal workspace tab");
    check(applied.outerTree.children[1] === "timeline", "Keep global timeline full width");
    const repeated = withProjectLayout("ros", [scan, tf], [], applied);
    equal(repeated.outerTree, applied.outerTree, "Do not duplicate TF view");
    const next = withProjectLayout("gps", [], [], { ...original, outerTree: "timeline" });
    check(collectIds(next.outerTree).has("workspace"), "Restore a closed canvas");
    equal(restoreBindings(next, [objects]), next, "Keep unmatched bindings after restore");
    const collapsed = withProjectLayout("remote", [], [], { ...original,
      outerTree: { ...original.outerTree, splitPercentages: [0, 100] } });
    check((collapsed.outerTree.splitPercentages?.[0] ?? 50) > 0, "Restore a collapsed canvas");

    const flight = top("px4", [json(13, "/fmu/out/vehicle_attitude", "roll", "pitch", "yaw"),
      json(14, "/fmu/out/vehicle_status", "nav_state")]);
    check(flight.gauge.settings.pa === "nav_state" && flight.raw.bindId === 14, "Flight status and telemetry");
    equal(plotSeriesOf(flight.plot).map(s => s.path), ["roll", "pitch", "yaw"], "Attitude series");
    const px4 = ros(17, "/attitude", "px4_msgs/msg/VehicleAttitude");
    px4.paths = ["timestamp", "q.0", "q.1", "q.2", "q.3"];
    equal(plotSeriesOf(make("px4", [px4]).plot).map(s => s.path), px4.paths.slice(1), "Declared quaternion components");
    const rc=ros(18,"/radio","px4_msgs/msg/InputRc");
    const flightDeck=make("px4",[px4,rc]);
    check(flightDeck.proA1.bindId===17 && flightDeck.proC3.bindId===18,"Declared PX4 inputs survive topic remapping");
    const one=make("px4",[px4]);
    check(one.proA1.settings.singleTopic && !one.proC3,"No invented RC channels");
    const mixed=make("px4",[{...px4,topic:"/uavA/fmu/out/vehicle_attitude"},{...rc,topic:"/uavB/fmu/out/input_rc"}]);
    check(mixed.proA1.settings.unbound && !mixed.proC3,"Do not join sensor inputs across aircraft");
    const duplicate=make("px4",[px4,{...px4,id:19}]);
    check(duplicate.proA1.settings.unbound,"Duplicate attitude inputs require a choice");
    const demo=make("px4",[{...json(23,"/gust-flight/state","roll_deg","pitch_deg","rc.0"),schemaName:"traxis.pro.quad-flight"}]);
    check(demo.proA1.bindId===23 && demo.proC3.bindId===23,"Flight example supplies both pilots' instruments");
    const remote = top("remote", [json(15, "/system/health", "seq", "cpu_pct"), json(16, "/system/logs")]);
    check(remote.table.bindId === 15 && remote.log.bindId === 16 && plotSeriesOf(remote.plot)[0]?.path === "cpu_pct",
      "Telemetry, logs and table");
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(async () => {
    const { PROJECTS, withProjectLayout } = await import("/src/layout/layouts.ts");
    const { defaultOuter, collectIds, loadLayoutV2, saveLayoutV2 } = await import("/src/panels/registry.ts");
    const current = { version: 2, ...defaultOuter(), inner: { version: 1, windows: {}, tree: null } };
    for (const id of PROJECTS) {
      const layout = withProjectLayout(id, [], [], current);
      saveLayoutV2("synthetic", layout);
      const { inner } = loadLayoutV2("synthetic");
      if (inner.tree.direction !== "column" || collectIds(inner.tree).size !== Object.keys(inner.windows).length ||
        (id !== "ros" && inner.tree.children[1].type !== "tabs")) throw new Error("Compact layout round trip: " + id);
    }
  });
  console.log("PASS project layouts, matching and workspace restore");
} finally {
  await browser.close();
}
