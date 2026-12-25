import { can, nmea2000 } from "./can.ts";
import { mavlink } from "./mavlink.ts";
import { nmea } from "./nmea.ts";
import { ulog } from "./ulog.ts";
import { fileLimit, Records, reject } from "./records.ts";
import { canLog, protocolLog } from "./extensions.ts";

export function decode(name:string, data:Uint8Array, dbc?:Uint8Array) {
  if (data.length > fileLimit) reject("limit");
  if (!protocolLog.test(name)) reject("unsupported");
  if (dbc && !canLog.test(name)) reject("dictionary");
  const records=new Records();
  if (canLog.test(name)) can(data,dbc,records);
  else if (/\.(?:tlog|mavlink|mavlog)$/i.test(name)) mavlink(data,/\.tlog$/i.test(name),records);
  else if (/\.(?:ulg|ulog)$/i.test(name)) ulog(data,records);
  else if (/\.n2k$/i.test(name)) nmea2000(data,records);
  else nmea(data,records);
  return records.finish();
}
