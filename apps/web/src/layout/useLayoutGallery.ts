import {useEffect, useState} from "react";
import type {SavedLayout} from "./portable";
import {valid} from "./layoutFiles";

interface GalleryItem {
  id:string;
  name:string;
  alias:string;
  saved:SavedLayout;
}

// Read only layout JSON from the viewer's own registry. No recording needs
// to be opened to draw these thumbnails.
export function useLayoutGallery(enabled:boolean) {
  const [items,setItems]=useState<GalleryItem[]>([]);
  const [failed,setFailed]=useState(false);
  const [loaded,setLoaded]=useState(false);
  useEffect(()=>{
    if(!enabled || loaded)return;
    const ctl=new AbortController();
    const {signal}=ctl;
    async function json(path:string) {
      const response=await fetch(new URL(path,document.baseURI),{signal,redirect:"error",mode:"same-origin"});
      if(!response.ok)throw Error(String(response.status));
      return response.json();
    }
    void (async()=>{
      const entries:GalleryItem[]=[];
      const seen=new Set<string>();
      let partial=false;
      try {
        const index=await json("registry/layouts/index.json");
        if(!Array.isArray(index?.layouts))throw Error();
        // The packaged registry is small. Read entries serially to bound requests.
        for(const item of index.layouts) {
          if(signal.aborted)return;
          if(typeof item?.id!=="string" || !item.id || seen.has(item.id) || typeof item.title!=="string" ||
             typeof item.url!=="string" || !/^registry\/layouts\/[\w-]+\.json$/.test(item.url))continue;
          seen.add(item.id);
          try {
            const saved=valid(await json(item.url));
            entries.push({id:"gallery:"+item.id,name:item.title,alias:String(item.description??""),saved});
          } catch { partial=true; }
        }
      } catch { partial=true; }
      if(!signal.aborted) {
        setItems(entries);
        setFailed(partial);
        setLoaded(true);
      }
    })();
    return ()=>ctl.abort();
  },[enabled,loaded]);
  return {items,failed,retry:()=>{setFailed(false);setLoaded(false);}};
}
