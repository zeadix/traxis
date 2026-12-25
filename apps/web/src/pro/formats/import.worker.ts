import { decode } from "./decode";
import { fileLimit, reject, type Reason, type Report, type Sample } from "./records";

export type Reply =
  | { error:Reason }
  | { batch:Sample[] }
  | { report:Report }
  | { progress:"convert"|"open" };

let pending:Sample[]|undefined, report:Report|undefined;
let cursor=0;
const send=(message:Reply)=>self.postMessage(message);
self.onmessage=async(event:MessageEvent<{file:File;dictionary?:File}|null>)=>{
  try {
    if (event.data) {
      const {file,dictionary}=event.data;
      if (file.size > fileLimit || (dictionary?.size??0)>2*1024*1024) reject("limit");
      const data=new Uint8Array(await file.arrayBuffer());
      const dbc=dictionary ? new Uint8Array(await dictionary.arrayBuffer()) : undefined;
      send({progress:"convert"});
      const result=decode(file.name,data,dbc);
      pending=result.samples;
      report=result.report;
      send({progress:"open"});
    }
    // At most one batch in the receiving queue. Yield between batches for
    // input events, cancellation and progress updates on the main thread.
    if (!pending || !report) return;
    if (cursor===pending.length) {send({report});return;}
    let size=0;
    const from=cursor;
    while (cursor<pending.length && cursor-from<512 && size<512*1024) size+=pending[cursor++].size;
    send({batch:pending.slice(from,cursor)});
  } catch (error) {
    send({error:error instanceof Error ? error.message as Reason : "invalid"});
  }
};
