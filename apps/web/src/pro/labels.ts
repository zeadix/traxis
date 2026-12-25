import { localText, getLang } from "../i18n";
import {isProId} from "./catalog";
import gallery from "../start/galleryWords.json";
import words from "./words.json";
export type Word=keyof typeof words;
export const label=(key:Word)=>(getLang()==="zh" ? words[key][0] : localText(words[key][1]));
export const profileName=(id:string)=>isProId(id)?(getLang()==="zh" ? gallery[id][0] : localText(gallery[id][1])):
  Object.hasOwn(words,id)?label(id as Word):label("unknown");
