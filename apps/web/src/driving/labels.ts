import {getLang,localText} from "../i18n";
import words from "./words.json";
import views from "./viewWords.json";
const translate = (pair:string[])=>getLang()==="zh"?pair[0]:localText(pair[1]);
export type Label=keyof typeof words;
export const label=(id:Label)=>translate(words[id]);
const fields:Record<string,keyof typeof views>={
  takeover_request:"request",active_function:"function",operation_mode:"operation",
  parking_type:"type",remaining_distance:"remaining",target_slot_id:"target",fault_code:"fault",
};
export function fieldName(field:string) {
  if(field.startsWith("functions."))return field.slice(10);
  if(field==="scene")return label("geometry");
  if(field==="control_mode")return label("controls");
  if(field==="functions")return label("functions");
  const key=fields[field]??field;
  return Object.hasOwn(views,key)?translate(views[key as keyof typeof views]):field;
}
export function flagLabel(key:string,value:string) {
  if(key==="in_transition")return translate(value==="true"?views.switching:views.stable);
  if(key==="control_enabled")return translate(value==="true"?views.enabled:views.disabled);
}
