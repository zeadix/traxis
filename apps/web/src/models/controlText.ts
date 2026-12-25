import {getLang, localText} from "../i18n";
import {modelName} from "../extensions/modelPacks";
import type {ModelSpec} from "./types";
import words from "./controlWords.json";

export type Label=keyof typeof words;
export const label=(id: Label)=>getLang()==="zh" ? words[id][0] : localText(words[id][1]);
export function nameOf(spec: ModelSpec){
  if(spec.pack)return modelName(spec);
  if(spec.shape==="local")return spec.name;
  return getLang()==="zh" ? spec.zh||spec.name : localText(spec.name);
}
