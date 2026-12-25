import { localText, getLang } from "../i18n.ts";
import words from "./fieldLabels.json" with {type:"json"};

// Localize the mapping target only. Source paths, units and saved keys must remain exact.
export function fieldLabel(key:string,lang=getLang()) {
  return Object.hasOwn(words,key) ? (lang==="zh" ? words[key as keyof typeof words][0] : localText(words[key as keyof typeof words][1])) : key;
}
