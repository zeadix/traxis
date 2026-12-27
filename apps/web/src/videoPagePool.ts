// Same recording only. Hints never select a URL or request an inactive camera.
// The first reader owns the original range. Followers reuse only verified pages.
const SIZE = 65536;
const MAX_REFS = 4096;
const MAX_CACHED = 64;
type Read = (lo:number, hi:number) => Promise<Uint8Array | null>;
type Verified = Promise<Uint8Array | null>;

export class VideoPagePool {
  private byPath = new Map<string,Map<number,string>>();
  private pending = new Map<string,Verified>();
  private ready = new Map<string,Uint8Array>();

  private maxCached = MAX_CACHED;

  // Verified pages are an auxiliary cache. Keep them within 1/64 of
  // this source's sparse budget, also on memory-constrained devices.
  setBudget(bytes:number) {
    if(!Number.isFinite(bytes))return;
    this.maxCached=Math.max(0,Math.min(MAX_CACHED,Math.floor(bytes/(64*SIZE))));
    while(this.ready.size>this.maxCached)this.ready.delete(this.ready.keys().next().value!);
  }

  static create(hints: unknown) {
    if (!globalThis.crypto?.subtle || !hints || typeof hints !== "object" || Array.isArray(hints)) return;
    const pool = new VideoPagePool();
    let remaining = MAX_REFS;
    for (const [digest, refs] of Object.entries(hints)) {
      if (!/^[0-9a-f]{64}$/.test(digest) || !Array.isArray(refs) || refs.length < 2 ||
          (remaining -= refs.length) < 0) return;
      for (const ref of refs) {
        if (!Array.isArray(ref) || ref.length !== 2) return;
        const [path,n] = ref;
        if (typeof path !== "string" || !/^tracks\/track-\d{3,10}-pack-\d{5,10}\.bin$/.test(path) ||
            !Number.isSafeInteger(n) || n < 1 || !Number.isSafeInteger(n*SIZE)) return;
        const table = pool.byPath.get(path) ?? new Map<number,string>();
        if (table.has(n)) return;
        table.set(n,digest);
        pool.byPath.set(path,table);
      }
    }
    return pool.byPath.size ? pool : undefined;
  }

  has(path:string) { return this.byPath.has(path); }

  private publish(key:string, source:Verified, at:number, expected:number) {
    const task = source.then(async data => {
      if (data?.length !== expected) return null;
      const page = data.slice(at, at+SIZE);
      if (page.length !== SIZE) return null;
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256",page));
      if (!digest.every((b,i) => b === parseInt(key.slice(2*i,2*i+2),16))) return null;
      if (!this.maxCached) return page;
      if (this.ready.size >= this.maxCached) this.ready.delete(this.ready.keys().next().value!);
      this.ready.set(key,page);
      return page;
    }).catch(() => null).finally(() => this.pending.delete(key));
    this.pending.set(key,task);
  }

  async read(path:string, from:number, to:number, read:Read):Verified {
    const pages = this.byPath.get(path);
    const size = to-from+1;
    if (!pages || from%SIZE || size < SIZE || size > 16*1024*1024) return read(from,to);
    const pieces: {start:number; end:number; result:Verified; shared:boolean}[] = [];
    const direct = (start:number,end:number) => {
      if (start >= end) return;
      const result = read(from+start,from+end-1);
      pieces.push({start,end,result,shared:false});
      for (let p=start; p+SIZE<=end && this.pending.size<256; p+=SIZE) {
        const key = pages.get((from+p)/SIZE);
        if (key && !this.pending.has(key) && !this.ready.has(key))
          this.publish(key,result,p-start,end-start);
      }
    };
    let next=0;
    for (let p=0; p+SIZE<=size; p+=SIZE) {
      const key = pages.get((from+p)/SIZE);
      if (!key) continue;
      const match = this.pending.get(key) ?? this.ready.get(key);
      if (!match) continue;
      if (match instanceof Uint8Array) {
        this.ready.delete(key);
        this.ready.set(key,match);
      }
      direct(next,p);
      next=p+SIZE;
      pieces.push({start:p,end:next,result:Promise.resolve(match),shared:true});
    }
    if (!next) {
      direct(0,size);
      return pieces[0]!.result;
    }
    direct(next,size);
    const data = await Promise.all(pieces.map(({result})=>result));
    // A non-range server returned the whole original pack.
    const whole = data.find((v,i)=>!pieces[i]!.shared && v && v.length>size);
    if (whole) return whole;
    if (data.some((v,i)=>!v && !pieces[i]!.shared)) return null;
    if (data.some((v,i)=>v?.length !== pieces[i]!.end-pieces[i]!.start))
      return read(from,to);
    const output = new Uint8Array(size);
    pieces.forEach(({start},i)=>output.set(data[i]!,start));
    return output;
  }
}
