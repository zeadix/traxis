import assert from "node:assert/strict";
import test from "node:test";
import {XvpLiveClient,OP_BLOCK,OP_HELLO,OP_INDEX_DELTA,OP_SUBSCRIBE} from "../ros/xvp-live.ts";

test("recorder preview follows segment-local indexes, ignores old sockets and cancels retries",()=>{
  const originalWs = globalThis.WebSocket;
  const originalWindow = globalThis.window;
  const sockets:Socket[] = [];
  let retry: (()=>void)|undefined;
  class Socket {
    static OPEN=1;
    readyState=1;
    sent=[];
    constructor(){sockets.push(this);}
    send(packet:Uint8Array){
      this.sent.push([packet[0],JSON.parse(new TextDecoder().decode(packet.slice(5)))]);
    }
    packet(op:number,data:Uint8Array) {
      const buf=new Uint8Array(5+data.length);
      buf[0]=op;
      new DataView(buf.buffer).setUint32(1,data.length,true);
      buf.set(data,5);
      this.onmessage({data:buf.buffer});
    }
    close(){this.onclose({reason:""});}
  }
  globalThis.WebSocket=Socket;
  globalThis.window={setTimeout:(fn:()=>void)=>{retry=fn;return 0;},clearTimeout:()=>retry=undefined};
  let channels:number[]=[];
  const blocks:number[]=[];
  const client=new XvpLiveClient({url:"ws://localhost",createPackage:()=>({
    channels_json:()=>JSON.stringify(channels.map(id=>({id}))),
    apply_index_delta:()=>JSON.stringify({blocks:14,applied:1}),
    add_block(){},
  }),onData:d=>blocks.push(d.blocks)});
  try{
    client.connect();
    const first=sockets[0];
    first.onopen();
    first.packet(OP_INDEX_DELTA,new Uint8Array(1));
    assert.equal(first.sent.length,1);
    channels=[22];
    first.packet(OP_INDEX_DELTA,new Uint8Array(1));
    assert.deepEqual(first.sent.at(-1),[OP_SUBSCRIBE,{channelIds:[22],t0:0,t1:0}]);
    assert.deepEqual(blocks,[]);
    first.packet(OP_BLOCK,new Uint8Array(17));
    first.close();
    retry!();
    const second=sockets[1];
    second.onopen();
    assert.deepEqual(second.sent,[[OP_HELLO,{version:1,pkgId:"live",sinceIndexSeq:0}]]);
    channels=[3,9];
    second.packet(OP_INDEX_DELTA,new Uint8Array(1));
    assert.deepEqual(second.sent.at(-1),[OP_SUBSCRIBE,{channelIds:[3,9],t0:0,t1:0}]);
    first.packet(OP_BLOCK,new Uint8Array(17));
    second.packet(OP_BLOCK,new Uint8Array(17));
    assert.deepEqual(blocks,[1,1]);
    second.close();
    assert.ok(retry);
    client.disconnect();
    assert.equal(retry,undefined);
  }finally{
    client.disconnect();
    globalThis.WebSocket=originalWs;
    globalThis.window=originalWindow;
  }
});
