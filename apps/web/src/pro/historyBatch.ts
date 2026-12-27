import type { ChannelLike } from "../panels/registry";
import type { Signals } from "./types";
import { obj } from "../robot/robotData.ts";
import { merge, memberRows, type ValueAt } from "./signals.ts";

export type Packet = { channel: ChannelLike; ns: number } & (
  | { type: "decoded"; value: Signals }
  | { type: "json"; bytes: Uint8Array }
  | { type: "ros" | "base64"; text: string }
);
export type Batch = {
  frames: { ns: number; packets: Packet[] }[];
  primary: number | null;
  settings: Signals;
  t0: number;
  maxAge: number;
};
export type Stamp = { ns: number; t: number; data: Signals };

const utf8 = new TextDecoder();

function decode(packet: Packet): ValueAt | undefined {
  const { channel, ns } = packet;
  try {
    let raw: unknown;
    switch (packet.type) {
      case "decoded": raw = packet.value; break;
      case "json": raw = JSON.parse(utf8.decode(packet.bytes)); break;
      case "ros": raw = JSON.parse(packet.text).value; break;
      case "base64": {
        const bytes = Uint8Array.from(atob(JSON.parse(packet.text).base64), c => c.charCodeAt(0));
        raw = JSON.parse(utf8.decode(bytes));
        break;
      }
    }
    const value = typeof raw === "string" && channel.topic.endsWith("/robot_description") ? {data:raw} : obj(raw);
    if (Object.keys(value).length) return { channel, ns, value };
  } catch {
    // A malformed sample remains a gap. Adjacent packets can still be valid.
  }
}

/** Structured cloning preserves repeated references. A slow sensor is decoded
 * just once per batch even when it spans many fast samples. */
export function expandBatch({ frames, settings, primary, t0, maxAge }: Batch): Stamp[] {
  const cache = new Map<Packet, ValueAt | undefined>();
  return frames.map(({ ns, packets }) => {
    const active: ValueAt[] = [];
    for (const packet of packets) {
      if (packet.ns > ns || ns - packet.ns > maxAge) continue;
      if (!cache.has(packet)) cache.set(packet, decode(packet));
      const row = cache.get(packet);
      if (row) active.push(row);
    }
    const rows = memberRows(active, settings.deviceMember, primary);
    const data = rows.length === 1 && !settings.mapping && !settings.partNames &&
      rows[0].channel.schemaName?.startsWith("traxis.pro.") ? rows[0].value : merge(rows, settings, primary);
    return { ns, t: (ns - t0) / 1e9, data };
  });
}
