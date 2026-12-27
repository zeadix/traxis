// One metadata table for the gallery and the independently published catalog.
import type {StringKey} from "../i18n";
import type {Project} from "../layout/layouts";
import type {SampleGroup,Sample} from "./catalog";

type Local = [string, SampleGroup, StringKey, StringKey, Sample["duration"]?, Project?];
export const builtins: Local[] = [
  ["drive","vehicle","samples.drive","samples.driveDesc",30],
  ["arm","robot","samples.arm","start.arm",16,"arm"],
  ["amr","robot","start.amrTitle","start.amr",16,"amr"],
  ["grasp","robot","start.graspTitle","start.grasp",16,"grasp"],
  ["humanoid","robot","start.humanoidTitle","start.humanoid",16,"humanoid"],
  ["misc-ros2","ros","app.sampleRos2","app.sampleRos2Desc","snapshot"],
  ["misc-ros2-bundle","ros","app.sampleBundle","app.sampleBundleDesc","snapshot"],
  ["markers-ros2","ros","app.sampleMarkers","app.sampleMarkersDesc","snapshot"],
  ["images-ros2","ros","samples.images","samples.imagesDesc","snapshot"],
  ["simple-ros1","ros","samples.ros1","samples.poseDesc",.99],
  ["simple-ros2","ros","samples.ros2","samples.simpleDesc",.99],
];

export function localUrl(id:string,group:SampleGroup) {
  return (group==="ros"?"/ros-samples/":"/samples/") + (id==="misc-ros2-bundle"?"misc-ros2.xvp":id);
}
