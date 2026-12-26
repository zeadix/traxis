export interface RecordingSink {
  write(data:Uint8Array<ArrayBuffer>):Promise<void>;
  finish(commit:boolean):Promise<void>;
}

// Retry only transport failures. A write error may have partially written to disk.
// Never concatenate byte ranges from different generations of a recording.
export async function downloadRecording(
  request:(offset?:number)=>Promise<Response>,
  create:(size:number)=>Promise<RecordingSink>,
  signal:AbortSignal,
  progress:(done:number,size:number)=>void,
){
  let response=await request();
  const size=Number(response.headers.get("content-length"));
  const tag=response.headers.get("etag");
  let offset=0;
  let sink:RecordingSink|undefined;
  try{
    if(response.status!==200||!Number.isSafeInteger(size)||size<1||!response.body)throw Error("Invalid download");
    signal.throwIfAborted();
    sink=await create(size);
    progress(0,size);
    for(let attempt=0;;attempt++){
      signal.throwIfAborted();
      if(attempt){
        response=await request(offset);
        if(response.status!==206||response.headers.get("etag")!==tag ||
          response.headers.get("content-range")!==`bytes ${offset}-${size-1}/${size}`||
          Number(response.headers.get("content-length"))!==size-offset)throw Error("Recording changed");
      }
      const reader=response.body?.getReader();
      if(!reader)throw Error("Missing body");
      try{
        while(true){
          signal.throwIfAborted();
          const next=await reader.read().catch(()=>undefined);
          if(!next || next.done){
            if(next?.done && offset===size){
              signal.throwIfAborted();
              await sink.finish(true);
              return;
            }
            if(offset<size && attempt<2 && tag && /^"[^"]+"$/.test(tag)) break;
            throw Error("Incomplete download");
          }
          if(offset+next.value.byteLength>size)throw Error("Invalid length");
          for(let start=0;start<next.value.length;start+=1048576){
            signal.throwIfAborted();
            const bytes=next.value.slice(start,start+1048576);
            await sink.write(bytes);
            offset+=bytes.byteLength;
          }
          progress(offset,size);
        }
      }finally{reader.releaseLock();}
    }
  }catch(e){
    await response.body?.cancel().catch(()=>{});
    await sink?.finish(false).catch(()=>{});
    throw e;
  }
}
