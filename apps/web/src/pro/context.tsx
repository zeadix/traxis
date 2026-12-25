import {useState, createContext, useContext, useCallback, type ReactNode} from "react";

import type {Version} from "../versions";
const Context=createContext({active:{} as Record<string,string>, choose:(_device:string,_id:string)=>{}, versions:[] as Version[]});
export function DeviceProvider({children,versions,sample}:{children:ReactNode;versions:Version[];sample?:string}){
  const [active,update]=useState<Record<string,string>>(()=>{
    const selected:Record<string,string>={};
    if(sample==="quadruped")selected["/quadruped"]="RR";
    if(sample==="quad-load")selected["/quad-load"]="FL";
    if(sample==="biped")selected["/biped"]="L";
    if(sample==="hexapod")selected["/hexapod"]="ML";
    return selected;
  });
  const choose=useCallback((device:string,id:string)=>update(previous=>({...previous,[device]:id})),[]);
  return <Context.Provider value={{active,choose,versions}}>{children}</Context.Provider>;
}
export const useDevices=()=>useContext(Context);
