import assert from "node:assert/strict";
import { test } from "node:test";
import { topicSearch, topicResults } from "./topicSearch.ts";

const rows = ["", "/rear/Image", "/FRONT/Image", "/front/image_raw", "/Front/Other", "/车身/前摄像头", "/front/image"].map((label,i) =>
  ({value:i ? String(i) : "",label:label || "Off",detail:i===4 ? "CameraInfo" : ""}));
const ids = (input:string) => topicResults(rows,input).map(row=>row.value);

test("case, whitespace, ranking, repeated labels and original values",()=>{
  assert.deepEqual(ids("  \t/FRONT/image　"),["2","6","3"]);
  assert.deepEqual(ids("/front/image"),["6","2","3"]);
  assert.deepEqual(ids(" imAGE "),["1","2","6","3"]);
  assert.deepEqual(ids("  FrIMG  "),["2","3","6"]);
  assert.deepEqual(ids("image  front"),["2","3","6"]);
  assert.deepEqual(ids("车 前头"),["5"]);
  assert.deepEqual(ids("CAMERAinfo"),["4"]);
  assert.deepEqual(ids("  "),rows.map(row=>row.value));
  assert.equal(rows[2].label,"/FRONT/Image");
});

test("no wildcard syntax, invalid or absent options",()=>{
  assert.deepEqual(ids("OFF"),[]);
  assert.deepEqual(ids(".*[]"),[]);
  assert.deepEqual(topicResults([], "foo"),[]);
  assert.equal(topicSearch("  /T F  ").matches("/tf"),true);
  assert.equal(topicSearch("aab").matches("ab"),false);
});

test("prefer direct camera matches but preserve aliases and fuzzy fallback",()=>{
  const list = [{value:"a",label:"/sensors/cameras/front/raw_image",alias:"Main"},
    {value:"b",label:"/sensors/cameras/rear/raw_image"}];
  assert.deepEqual(topicResults(list," REAR ",true),[list[1]]);
  assert.deepEqual(topicResults(list," frntrw ",true),[list[0]]);
  assert.deepEqual(topicResults(list,"MAIN",true),[list[0]]);
});
