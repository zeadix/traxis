import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { VideoPagePool } from "./videoPagePool.ts";

const a = "tracks/track-001-pack-00000.bin";
const b = "tracks/track-004-pack-00000.bin";
const page = 65536;
const data = new Uint8Array(page*3+7);
data.fill(92,page,page*2);
const key = createHash("sha256").update(data.subarray(page,page*2)).digest("hex");
const hints = {[key]:[[a,1],[b,1]]};
const read = async (x:number,y:number)=>data.slice(x,y+1);

test("different video tracks share only verified interior pages", async () => {
  const pool = VideoPagePool.create(hints)!;
  const expected=data.slice();
  expected[0]=55;
  expected[2*page]=11;
  const calls:number[][]=[];
  const [original,second] = await Promise.all([
    pool.read(a,0,data.length-1,read),
    pool.read(b,0,data.length-1,async(x,y)=>{
      calls.push([x,y]);
      return expected.slice(x,y+1);
    }),
  ]);
  assert.deepEqual(calls,[[0,page-1],[2*page,data.length-1]]);
  assert.deepEqual(original,data);
  assert.deepEqual(second,expected);
  second!.fill(2);
  assert.deepEqual(await pool.read(b,page,2*page-1,async()=>assert.fail()),data.slice(page,2*page));
  assert.deepEqual(await VideoPagePool.create(hints)!.read(a,page,2*page-1,read),data.slice(page,2*page));
});

test("corrupt, canceled, short or whole responses never supply a sibling", async () => {
  for(const value of [null, data, new Uint8Array(1), new Uint8Array(page)]) {
    const pool = VideoPagePool.create(hints)!;
    const [,second] = await Promise.all([
      pool.read(a,page,2*page-1,async()=>value),
      pool.read(b,page,2*page-1,read),
    ]);
    assert.deepEqual(second,data.slice(page,2*page));
  }
  const pool=VideoPagePool.create(hints)!;
  await pool.read(a,page,2*page-1,read);
  assert.equal(await pool.read(b,0,2*page-1,async()=>data),data);
  assert.equal(await pool.read(b,0,2*page-1,async()=>null),null);
});

test("ignore malformed, duplicate, external or excessive page hints",()=>{
  for(const invalid of [undefined,null,{},[1],{bad:hints[key]},
    ...[[],[[a,1]],[[a,1],[a,1]],[[b,1],["../",1]],[[a,1],[b,-1]],
      [[a,0],[b,0]],Array(4097).fill([b,1])].map(v=>({[key]:v}))])
    assert.equal(VideoPagePool.create(invalid),undefined);
});

test("page ownership stays local to one recording, with bounded eviction and original ranges at edges", async () => {
  const table: Record<string, [string,number][]> = {};
  const make = (n:number) => new Uint8Array(page).fill(n);
  for (let i=1; i<=65; i++) {
    const digest = createHash("sha256").update(make(i)).digest("hex");
    table[digest] = [[a,i],[b,i]];
  }
  const pool = VideoPagePool.create(table)!;
  for (let i=1; i<=65; i++) {
    const from = i*page;
    await pool.read(a,from,from+page-1,async()=>make(i));
    // A follower awaits the owner even if digest validation is still pending.
    assert.deepEqual(await pool.read(b,from,from+page-1,async()=>assert.fail()),make(i));
  }
  const calls: number[][] = [];
  const fetch = async (lo:number,hi:number) => {
    calls.push([lo,hi]);
    return new Uint8Array(hi-lo+1);
  };
  await pool.read(b, page,2*page-1,fetch);
  await pool.read(b, 65*page,66*page-1,async()=>assert.fail());
  await VideoPagePool.create(table)!.read(b,65*page,66*page-1,fetch);
  await pool.read(a,65*page+1,66*page,fetch);
  await pool.read(b,65*page,65*page+2,fetch);
  assert.deepEqual(calls,[[page,2*page-1],[65*page,66*page-1],[65*page+1,66*page],[65*page,65*page+2]]);
});

test("an auxiliary cache can shrink while retaining only the most recently used page",async()=>{
  const k2=createHash("sha256").update(data.subarray(page*2,page*3)).digest("hex");
  const pool=VideoPagePool.create({...hints,[k2]:[[a,2],[b,2]]})!;
  await pool.read(a,page,3*page-1,read);
  await pool.read(b,page,3*page-1,async()=>assert.fail());
  await pool.read(b,page,2*page-1,async()=>assert.fail());
  pool.setBudget(64*page);
  await pool.read(a,page,2*page-1,async()=>assert.fail());
  let calls=0;
  await pool.read(a,2*page,3*page-1,async(x,y)=>{calls++;return read(x,y);});
  assert.equal(calls,1);
});
