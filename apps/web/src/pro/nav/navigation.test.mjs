import test from "node:test";
import assert from "node:assert/strict";
import { attitude, beamScan, binSpacing, cpa, footprint, mission, normalize, offset, sticks, targets, windTo } from "./navigation.ts";
import { fields, moments, sample } from "./samples.ts";
import { merge } from "../signals.ts";

const near = (n, expected, tol = 1e-6) => assert.ok(Math.abs(n - expected) <= tol, n + " vs " + expected);
const source = (topic, value) => normalize({ $topics: { [topic]: value } });

test("PX4 remapped primary topics retain NED attitude and raw radio calibration requirements",()=>{
  const payload=(schema,value,primary=7)=>normalize(merge([{
    channel:{id:7,topic:"/unit/remapped",schemaName:schema,encoding:"cdr"}, ns:1, value,
  }],{},primary));
  const pose={q:[Math.SQRT1_2,0,0,Math.SQRT1_2]};
  near(payload("px4_msgs/msg/VehicleAttitude",pose).heading_deg,90);
  assert.equal(payload("px4_msgs/VehicleAttitude",{q:[1,2,3,4]}).heading_deg,undefined);
  assert.equal(payload("other/VehicleAttitude",pose).heading_deg,undefined);
  assert.equal(payload("px4_msgs/msg/VehicleAttitude",pose,8).heading_deg,undefined);
  const rc={values:[1530,1600,1000,1400,0],channel_count:4,rc_lost:false,rc_failsafe:false};
  const radio=payload("px4_msgs/msg/InputRc",rc);
  assert.deepEqual(radio.rc_raw,rc.values.slice(0,4));
  assert.ok(sticks(radio,{}).axes.every(n=>n===undefined));
  assert.equal(payload("px4_msgs/msg/InputRc",{...rc,rc_lost:true}).rc_raw,undefined);
});

test("PX4 home never becomes the aircraft position, MAVROS local and non-waypoint commands are omitted", () => {
  const home={lat:31,lon:120,valid_hpos:true};
  const topics={"/a/fmu/out/home_position":home};
  const noFix=normalize({...home,$topics:topics});
  assert.equal(noFix.lat,undefined);
  assert.deepEqual(noFix.home,{lat:31,lon:120});
  const position={lat:32,lon:121};
  const conflict={$topics:{...topics,"/a/fmu/out/vehicle_global_position":position},$conflicts:["lat","lon"]};
  assert.equal(normalize(conflict).lat,32);
  assert.equal(normalize({...conflict,lat:30,$mapped:["lat"]}).lat,30);
  assert.equal(normalize({...position,$topics:{"/a/fmu/out/vehicle_global_position":{...position,lat_lon_valid:false}}}).lon,undefined);
  const wp={x_lat:11,y_long:12,frame:3,command:16};
  const route=mission({waypoints:[wp,{...wp,command:177},{...wp,frame:1}]});
  assert.deepEqual(route.points,[[12,11],undefined,undefined]);
});

test("six bounded deterministic sources supply eleven instruments without aliasing missing fields", () => {
  assert.equal(Object.keys(fields).length, 11);
  const deviceTypes = {
    "quad-flight": "quad-flight", "fixed-wing": "fixed-wing", usv: "usv", "harbor-ais": "harbor-ais",
    "gust-flight": "quad-flight", shoal: "usv",
  };
  assert.deepEqual(Object.keys(moments).sort(), Object.keys(deviceTypes).sort());
  for (const [id, times] of Object.entries(moments)) {
    assert.equal(times.length, 3);
    for (const t of [-1,30.1,Infinity,NaN]) assert.deepEqual(sample(id,t), {});
    const timeseries = times.map(t => sample(id,t));
    assert.deepEqual(timeseries.reverse(), [...times].reverse().map(t => sample(id,t)));
    for (const t of [0, ...times, 30]) {
      const d = sample(id,t);
      assert.equal(d.deviceType, deviceTypes[id]);
      assert.ok(d.motors.length);
      assert.ok(d.motors.every(v => v.command >= 0 && v.command <= 100));
      assert.ok(d.rc.every(v => Math.abs(v) <= 1));
    }
  }
  assert.deepEqual(sample("external",3), {});
  assert.equal(sample("quad-flight",14).airspeed_mps,undefined);
  assert.equal(sample("usv",13).rudder_deg,undefined);
  assert.notEqual(sample("usv",13).port_rpm,sample("usv",13).starboard_rpm);
  assert.deepEqual(normalize({}),{});
});

test("PX4 NED and ArduPilot ENU resolve the same orientation, heading and climb signs", () => {
  const q = Math.SQRT1_2;
  const a = source("/drone/fmu/out/vehicle_attitude_v1",{ q:[q,0,0,q] });
  const b = source("/ap/pose/filtered",{ pose:{ orientation:{w:1,x:0,y:0,z:0} } });
  near(a.heading_deg,90);
  near(b.heading_deg,a.heading_deg);
  near(b.roll_deg,a.roll_deg);
  assert.deepEqual(attitude([0,0,0,0],"NED"),{});
  assert.deepEqual(attitude([97,2,5,1],"NED"),{});
  assert.equal(source("/mavros/imu/data",{orientation:{w:1,x:0,y:0,z:0},orientation_covariance:[-1]}).roll_deg,undefined);
  const p = source("/u/fmu/out/vehicle_local_position",{vx:3,vy:4,vz:-2,v_xy_valid:true,v_z_valid:true});
  const r = source("/ap/twist/filtered",{twist:{linear:{x:4,y:3,z:2}}});
  near(p.climb_mps,2);
  near(p.climb_mps,r.climb_mps);
  near(p.groundspeed_mps,5);
  near(p.cog_deg,r.cog_deg);
  assert.equal(source("/u/fmu/out/vehicle_local_position",{vx:3,vy:4}).groundspeed_mps,undefined);
  assert.equal(source("/u/fmu/out/vehicle_status",{arming_state:42}).armed,undefined);
  assert.equal(source("/ap/navsat/navsat0",{status:{status:-1},latitude:1,longitude:2}).lat,undefined);
});

test("Signal K units, explicit bindings and unknown sources remain distinct", () => {
  const d=normalize({navigation:{headingTrue:{value:Math.PI/2},speedThroughWater:{value:1}},environment:{depth:{belowTransducer:{value:2.5}}}});
  near(d.heading_deg,90);
  near(d.stw_mps,1);
  assert.equal(d.groundspeed_mps,undefined);
  assert.equal(d.depth_ref,"transducer");
  near(d.depth_m,2.5);
  const src={"/fmu/out/wind":{windspeed_east:-6,windspeed_north:0}};
  near(normalize({$topics:src}).wind_from_deg,90);
  const vector=windTo(normalize({$topics:src}));
  near(vector[0],-6);
  near(vector[1],0);
  assert.equal(windTo({wind_mps:1}),undefined);
  near(normalize({$topics:src,wind_mps:0}).wind_mps,0);
  assert.equal(normalize({$topics:src,$conflicts:["wind_mps"]}).wind_mps,undefined);
  assert.equal(source("/unknown",{q:[1,0,0,0]}).heading_deg,undefined);
  near(source("/signalk",{updates:[{values:[{path:"steering.rudderAngle",value:Math.PI/4}]}]}).rudder_deg,45);
});

test("AIS disambiguates MMSI, rejects stale positions and never extrapolates stationary or past encounters", () => {
  const d=sample("harbor-ais",5);
  const [target] = targets(d,30);
  const projection=cpa(d,target.row,target.rel);
  near(projection.seconds,10,.001);
  near(projection.metres,Math.hypot(20,8),.001);
  const closest=targets(sample("harbor-ais",15),30)[0];
  near(closest.range,projection.metres,.001);
  near(cpa(sample("harbor-ais",15),closest.row,closest.rel).seconds,0);
  const past=sample("harbor-ais",15.05),leaving=targets(past,30)[0];
  assert.equal(cpa(past,leaving.row,leaving.rel),undefined);
  assert.equal(cpa(d,d,[10,10]),undefined);
  assert.equal(cpa(d,target.row,[-30,-30]),undefined);
  assert.equal(cpa(d,{},[10,10]),undefined);
  assert.equal(targets(sample("harbor-ais",25),30)[0].range,undefined);
  const fresh=targets({...d,targets:[{...target.row,age_s:31},target.row]},30);
  assert.equal(fresh.length,1);
  assert.equal(fresh[0].stale,false);
  assert.equal(targets({...d,targets:[{...target.row,age_s:undefined}]},30)[0].range,undefined);
  near(offset([179.999,0],[-179.999,0])[0],222.39,.01);
  assert.equal(offset([0,0],[35,0]),undefined);
});

test("sonar spacing is one-way distance, never inferred from water depth", () => {
  assert.equal(binSpacing({depth_m:12}),undefined);
  assert.equal(binSpacing({sample_period_s:.002}),undefined);
  near(binSpacing({sound_speed_mps:1500,sample_period_s:.002}),1.5);
  assert.equal(binSpacing({bin_m:0}),undefined);
  const s=sample("usv",13);
  const peak=s.sonar.indexOf(Math.max(...s.sonar));
  near(peak*binSpacing(s),s.depth_m,.16);
});

test("sector imaging requires explicit non-overlapping angular extents and common calibrated range bins",()=>{
  const src=sample("usv",13);
  const scan=beamScan(src);
  assert.equal(scan.beams.length,9);
  assert.equal(scan.count,96);
  assert.equal(scan.spacing,.16);
  assert.deepEqual(scan.beams[4].echo,src.sonar);
  assert.notDeepEqual(scan.beams[0].echo,scan.beams[8].echo);
  assert.equal(beamScan(sample("harbor-ais",13)),undefined);
  assert.equal(beamScan({...src,bin_m:NaN}),undefined);
  assert.equal(beamScan({...src,beams:[src.beams[0],src.beams[0]]}),undefined);
  assert.equal(beamScan({...src,beams:[{...src.beams[0],end_deg:null}]}),undefined);
  assert.equal(beamScan({...src,beams:[src.beams[0],{...src.beams[1],echo:[0]}]}),undefined);
});

test("camera rays need real intrinsics, pose chain and an intersecting ground model", () => {
  const d=sample("quad-flight",14);
  assert.equal(footprint({...d,camera:undefined}),undefined);
  assert.equal(footprint({...d,heading_deg:undefined}),undefined);
  assert.equal(footprint({...d,ground_plane_m:undefined}).points,undefined);
  const nadir={...d, ground_plane_m:10,roll_deg:0,pitch_deg:0,heading_deg:0,
    gimbal_roll_deg:0,gimbal_pitch_deg:-90,gimbal_yaw_deg:0,
    camera:{fx:100,fy:100,cx:50,cy:50,width:100,height:100,mount:"body-frd",xyz_m:[0,0,0]}};
  const [topLeft,topRight] = footprint(nadir).points;
  near(topLeft[0],-5);near(topLeft[1],5);
  near(topRight[0],5);near(topRight[1],5);
  assert.equal(footprint({...nadir,gimbal_pitch_deg:0}).open,true);
});

test("RC mapping preserves raw channels until scale, direction and indices are known", () => {
  const d={rc_raw:[1200,1900,1495,1500]};
  assert.deepEqual(sticks(d,{}).values,d.rc_raw);
  assert.ok(sticks(d,{}).axes.every(x=>x==null));
  const axes=sticks(d,{rcChannels:"-2,1,3,5",rcMin:1000,rcMax:2000,rcMid:1500,rcDead:10}).axes;
  near(axes[0],-390/490);
  near(axes[1],-290/490);
  near(axes[2],0);
  assert.equal(axes[3],undefined);
  assert.deepEqual(sticks({rc:[-.25,.75,1,-1]},{}).axes,[-.25,.75,1,-1]);
});
