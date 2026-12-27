import { mcapSequence, xvpSelection } from "../../mcapSequence.ts";
export const canLog = /\.(?:log|can|candump)$/i;
export const protocolLog = /\.(?:tlog|mavlink|mavlog|ulg|ulog|nmea|nmea0183|ais|n2k|log|can|candump)$/i;
export const recordingAccept = ".xvp,.mcap,.bag,.tlog,.mavlink,.mavlog,.ulg,.ulog,.nmea,.nmea0183,.ais,.n2k,.log,.can,.candump,.dbc";

export function selectLog(files:File[]) {
  if (files.length>1 && files.every(file=>/\.xvp$/i.test(file.name)))
    return {file:xvpSelection(files),dictionary:undefined};
  if (files.length > 1 && files.every(file => /\.mcap$/i.test(file.name)))
    return {file: mcapSequence(files), dictionary: undefined};
  const dictionary=files.find(f=>/\.dbc$/i.test(f.name));
  const file=files.find(f=>f!==dictionary);
  return file && files.length===(dictionary ? 2 : 1) && (!dictionary || canLog.test(file.name))
    ? {file,dictionary} : undefined;
}
