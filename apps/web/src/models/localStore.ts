// Only explicit opt-ins reach IndexedDB. Store immutable file bytes under their
// digest, never the file handle, path, user-provided name or a remote URL.
const database = "traxis.local-models";
const store = "glb";
const limit = 8;
const valid = (id:unknown):id is string => typeof id==="string" && /^[a-f0-9]{64}$/.test(id);

function transaction<T>(mode:IDBTransactionMode, action:(s:IDBObjectStore, done:(value:T)=>void)=>void) {
  return new Promise<T>((resolve,reject)=>{
    const open = indexedDB.open(database,1);
    let blocked = false;
    open.onblocked = ()=>{blocked=true;reject(Error("GLB database unavailable"));};
    open.onerror = ()=>reject(open.error);
    open.onupgradeneeded = ()=>open.result.createObjectStore(store);
    open.onsuccess = ()=>{
      const db = open.result;
      if (blocked) { db.close(); return; }
      try {
        const tx = db.transaction(store,mode);
        let value:T;
        tx.oncomplete = ()=>resolve(value);
        tx.onabort = ()=>reject(tx.error ?? Error("GLB storage limit"));
        action(tx.objectStore(store),v=>{value=v;});
      } catch (e) { reject(e); }
      finally { db.close(); }
    };
  });
}

export function savedLocalIds() {
  return transaction<string[]>("readonly",(s,done)=>{
    const keys = s.getAllKeys(undefined,limit);
    keys.onsuccess = ()=>done(keys.result.filter(valid));
  });
}

export function saveLocalFile(id:string,file:File) {
  if (!valid(id) || !file.size || file.size>32*1024*1024) throw Error("GLB");
  return transaction<void>("readwrite",(s,done)=>{
    // Check and insert in a single transaction, including between open tabs.
    const keys = s.getAllKeys(undefined,limit);
    keys.onsuccess = ()=>{
      if (keys.result.length>=limit && !keys.result.includes(id)) { s.transaction.abort(); return; }
      const write = s.put(file.slice(0,file.size,"model/gltf-binary"),id);
      write.onsuccess = ()=>done();
    };
  });
}

export function savedFile(id:string) {
  if (!valid(id)) throw Error("GLB");
  return transaction<File|undefined>("readonly",(s,done)=>{
    const read = s.get(id);
    read.onsuccess = ()=>{
      const blob:unknown = read.result;
      done(blob instanceof Blob && blob.size<=32*1024*1024 ?
        new File([blob],id.slice(0,12)+".glb",{type:"model/gltf-binary"}) : undefined);
    };
  });
}

export function deleteSavedFile(id:string) {
  if (!valid(id)) throw Error("GLB");
  return transaction<void>("readwrite",(s,done)=>{
    const remove = s.delete(id);
    remove.onsuccess = ()=>done();
  });
}
