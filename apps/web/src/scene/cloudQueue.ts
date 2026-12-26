import type {CloudJob, expand} from "./cloudDecode.worker";
import type {PointCloudResult, pickColorMode} from "./pointcloud";

export interface ExpandedCloud {decoded:PointCloudResult;style:ReturnType<typeof pickColorMode>}
type Work={key:string;job:CloudJob;finish:(cloud?:ExpandedCloud)=>void};

/** One active scan and one replaceable pending target per visible standalone panel. */
export class CloudQueue {
  private active?:Work;
  private next?:Work;
  private worker?:Worker;
  private failed=false;
  private readonly make:()=>Worker;
  constructor(make=()=>new Worker(new URL("./cloudDecode.worker.ts",import.meta.url),{type:"module"})){
    this.make=make;
  }
  has(key:string){return this.active?.key===key||this.next?.key===key;}
  offer(work:Work){
    if(this.failed)return false;
    if(this.has(work.key))return true;
    if(this.active){this.next=work;return true;}
    this.active=work;
    try{
      const worker=this.worker??=this.make();
      worker.onmessage=(e:MessageEvent<ReturnType<typeof expand>>)=>{
        if(this.active!==work)return;
        const {points,style,offsets,bytes,fields}=e.data;
        const decoded:PointCloudResult={...points,fields:offsets?{
          fields,view:new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),base:i=>offsets[i],
        }:undefined};
        this.active=undefined;
        const next=this.next;
        this.next=undefined;
        if(next)this.offer(next);
        work.finish({decoded,style});
      };
      worker.onmessageerror=worker.onerror=()=>{
        if(this.active!==work)return;
        const pending=this.next??work;
        this.dispose();this.failed=true;
        pending.finish();
      };
      worker.postMessage(work.job,[work.job.message.data.buffer as ArrayBuffer]);
      return true;
    }catch{
      this.dispose();this.failed=true;return false;
    }
  }
  dispose(){
    this.active=undefined; this.next=undefined;
    this.worker?.terminate();this.worker=undefined;
  }
}
