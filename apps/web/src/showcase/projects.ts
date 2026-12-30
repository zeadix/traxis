import {streamLevels,streamUrl} from "./stream.ts";
import definitions from "./projects.json" with {type:"json"};
import {words} from "./guide.ts";
import type {Sample} from "../start/catalog";

export type Scenario = keyof typeof definitions;
export const scenarios=Object.keys(definitions) as Scenario[];
export const scenarioSpec=(id:Scenario)=>definitions[id];
export function scenarioAt(url:string) {
  if (streamLevels.some(level=>url===streamUrl(level))) return "streaming";
  return scenarios.find(id=>id!=="streaming" && url==="/samples/"+id);
}
export function scenarioCards(locale:string):Sample[] {
  return scenarios.map(id=>{
    const row=definitions[id];
    return {id,url:id==="streaming"?streamUrl("standard"):"/samples/"+id,name:words(row.title,locale),desc:words(row.description,locale),
      group:row.group as Sample["group"],duration:row.duration,
      keywords:[row.title,row.description,row.tags].join(" ")};
  });
}
