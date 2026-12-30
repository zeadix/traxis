import type { DataSource } from "../../datasource";
import type { ChannelLike } from "../../panels/registry";
import type { LabId } from "./index";
import { protocolFiles } from "./protocols.ts";
import { sequenceFiles } from "./sequence.ts";

export const labFileNames: Record<LabId,readonly string[]> = {
  sequence:["drive-01.mcap","drive-02.mcap","drive-03.mcap"],
  protocols:["motion.log","motion.dbc","flight.tlog","harbor.nmea","flight.ulg"],
  "gps-recovery":["fleet.csv"],
  acoustics:["bearing.wav"],
};

function gpsCsv(ds:DataSource,channels:ChannelLike[]) {
  const keys=["latitude","longitude","altitude","heading","speed","accuracy","cross_track_m"];
  const rows=[["topic","time_ns",...keys,"status"].join(",")];
  for(const ch of channels) {
    if(!/^\/fleet\/(alpha|bravo)\/(gps\/fix|route)$/.test(ch.topic))continue;
    const messages=JSON.parse(ds.query_messages!(ch.id,0,30e9,"",301)).messages;
    for (const {t,value} of messages)
      rows.push([ch.topic,t,...keys.map(k=>value[k]),value.status?.status].join(","));
  }
  return new File([rows.join("\r\n")+"\r\n"],"fleet.csv",{type:"text/csv"});
}

export function labFiles(id:LabId,ds:DataSource):File[] {
  if (id==="protocols") return protocolFiles();
  if (id==="sequence") return sequenceFiles();
  const channels = JSON.parse(ds.channels_json()) as ChannelLike[];
  if (id==="gps-recovery") return [gpsCsv(ds,channels)];
  const mic=channels.find(c=>c.topic==="/motor/microphone"&&c.encoding==="wav");
  const wav=mic && ds.raw_message_bytes?.(mic.id,0);
  return wav?.length ? [new File([wav.slice()],"bearing.wav",{type:"audio/wav"})] : [];
}
