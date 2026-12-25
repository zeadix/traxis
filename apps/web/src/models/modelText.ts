import {getLang, localText} from "../i18n";
import status from "./modelStatusWords.json";

export function modelMessage(code: string) {
  if (!Object.hasOwn(status,code)) return "";
  const pair=status[code as keyof typeof status];
  return getLang()==="zh" ? pair[0] : localText(pair[1]);
}
export const modelTitle=()=>modelMessage("title");
