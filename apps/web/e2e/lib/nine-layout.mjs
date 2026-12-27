import { readFileSync } from "node:fs";

// Keep minute and hour probes on the same 44-channel scene and camera wall.
export function nineMixedLayout(originalQuality) {
  const config = JSON.parse(readFileSync(new URL("../fixtures/layout-drive-all.json", import.meta.url), "utf8"));
  const { windows, tree } = config.inner;
  // gen_drive places five extra cameras ahead of the state channels.
  for (const [id, win] of Object.entries(windows)) {
    if (win.type === "video") delete windows[id];
    else if (win.bindId != null) win.bindId += 5;
  }
  windows["scene3d-1"].settings.sceneChannels = Array.from({ length: 44 }, (_, i) => i + 1);
  windows["plot-2"].settings = {series:[{channelId:17,path:"speed_kph",filter:""}]};
  windows.wall = {id:"wall", type:"wall", bindId:null, settings:{hidden:["i43","i44"],originalQuality}};
  tree.children[0] = "wall";
  return Buffer.from(JSON.stringify(config)).toString("base64url");
}
