// Require the drawing to be mounted, not merely present in an inactive tab.
// Keep this list independent from the layout generator, so a new project must
// declare its expected controls before it joins the public screenshot gallery.
import assert from "node:assert/strict";

const road=new Set(["tracking","regression","streaming","faults","sequence","gps-recovery","protocols",
  "aeb","regen","can","steering","motorcycle","apa","havp","highway-noa","urban-noa","takeover","lidar","fusion","drive"]);
const ros=new Set(["misc-ros2","misc-ros2-bundle","markers-ros2","images-ros2","simple-ros1","simple-ros2"]);
const drawings={
  arm:'[data-joint-diagram="arm"]',grasp:'[data-joint-diagram="arm"]',humanoid:'[data-joint-diagram="body"]',
  amr:'[data-base-drive="differential"] svg',omni:'[data-telemetry-kind="9"] canvas[aria-label]',
  force:'[data-telemetry-kind="8"] canvas[aria-label]',acoustics:'[data-pro-kind="C2"] tbody tr',
};
const professional={
  quadruped:"R1",hexapod:"R1","quad-load":"R1",biped:"R1","wheel-leg":"R5",tracked:"R5",
  bimanual:"R6","mobile-pick":"R8","quad-flight":"C3","fixed-wing":"C3","gust-flight":"C3",
  usv:"M2","harbor-ais":"M2",shoal:"M2",
};
export async function checkInstrument(page,id,{analysis=false}={}) {
  if(ros.has(id))return;
  const kind=professional[id];
  const gauge=k=>'[data-nav-kind="'+k+'"] canvas[aria-label]';
  const selector=road.has(id)?'[data-panel-type="demoCockpit"] canvas[aria-label*="°"]'
    :kind?.startsWith("R")?'[data-robot-instrument="'+kind+'"] svg'
    :kind?gauge(kind):drawings[id];
  assert.ok(selector,"Classify sample "+id);
  const wait=s=>page.locator(s).first().waitFor({state:"visible",timeout:10000});
  await wait(selector);
  if(id==="motorcycle")await wait('[data-steering-control="handlebar"] canvas');
  if(kind==="C3" && !analysis)await wait(gauge("A1"));
  if(id==="protocols")await Promise.all(["A1","M1"].map(k=>wait(gauge(k))));
  if(["apa","havp","highway-noa","urban-noa","takeover"].includes(id))await wait('[data-drive="driveMode"] strong[title]');
}
