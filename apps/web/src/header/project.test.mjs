import { test } from "node:test";
import assert from "node:assert/strict";
import { displayAddress, projectSource } from "./project.ts";

const webBase = "http://localhost:5183/viewer/?pkg=other";
test("desktop file name and parent keep native separators and literal characters", () => {
  for (const [raw, location] of [
    ["/logs/run #2?/a.xvp/", "/logs/run #2?"],
    ["/a.xvp","/"],
    [String.raw`C:\logs\a.xvp`, String.raw`C:\logs`],
    [String.raw`D:\a.xvp`, "D:\\"],
    [String.raw`\\server\team log\a.xvp`, String.raw`\\server\team log`],
  ]) assert.deepEqual(projectSource(raw), {name:"a.xvp", location, kind:"path"});
});

test("browser files, selected directories and examples do not invent absolute paths", () => {
  const file = {name:"robot.mcap", webkitRelativePath:"logs/arm/robot.mcap"};
  assert.deepEqual(projectSource("mem:local/23", {file}), {name:file.name, location:"logs/arm", kind:"file"});
  assert.equal(projectSource("mem:local/1", {file:{...file, webkitRelativePath:""}})?.location,"");
  assert.deepEqual(projectSource("local:run 01",{webBase}), {name:"run 01", location:"", kind:"directory"});
  assert.deepEqual(projectSource("/samples/aeb",{sample:"AEB", webBase}), {name:"AEB", location:"/samples/aeb", kind:"sample"});
  for (const raw of ["", "mem:blank", "mem:live", "mem:conv/window-2", "blob:https://example.org/uuid", "data:text/plain,hidden"]) {
    assert.equal(projectSource(raw, {webBase}), undefined);
  }
});

test("remote recordings and connection endpoints display without credentials or query strings", () => {
  assert.deepEqual(projectSource("https://user:pass@robot.test:8080/data/my%20run.mcap?key=abc#t=7"), {
    name:"my run.mcap", location:"https://robot.test:8080/data/my%20run.mcap", kind:"address"
  });
  assert.equal(projectSource("../logs/test.xvp",{webBase})?.location,"http://localhost:5183/logs/test.xvp");
  assert.equal(projectSource("https://example.org/robot",{sample:"Arm",webBase})?.name,"Arm");
  assert.equal(displayAddress("wss://host:8443/bridge?token=123"),"wss://host:8443/bridge");
  assert.equal(displayAddress("ws://[::1]:9090"),"ws://[::1]:9090");
  assert.equal(displayAddress("s3://bucket/a.xvp?ak=a&sk=b"),"s3://bucket/a.xvp");
  assert.equal(displayAddress("ws://bad host/?token=hidden"),"");
  assert.equal(projectSource("https://example.org/%ZZ?key=secret")?.name,"%ZZ");
});
