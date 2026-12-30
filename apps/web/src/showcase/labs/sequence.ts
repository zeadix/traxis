import { mcapSequence } from "../../mcapSequence.ts";

// Three independent indexed MCAPs. Each file can also be opened alone.
// Keep the schema/channel table identical while the brake controller only
// publishes a burst in the middle segment.
const encoder = new TextEncoder();
const magic = Uint8Array.of(137,77,67,65,80,48,13,10);
export const origin = 1_700_000_000_000_000_000n;
function join(...parts: Uint8Array[]) {
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let cursor = 0;
  for (const part of parts) { bytes.set(part, cursor); cursor += part.length; }
  return bytes;
}
function u(n: number | bigint, length = 8) {
  const bytes = new Uint8Array(length);
  const v = new DataView(bytes.buffer);
  if (length === 8) v.setBigUint64(0, BigInt(n), true);
  else if (length === 4) v.setUint32(0, Number(n), true);
  else v.setUint16(0, Number(n), true);
  return bytes;
}
function string(text: string) {
  const bytes = encoder.encode(text);
  return join(u(bytes.length, 4), bytes);
}
function record(op: number, ...parts: Uint8Array[]) {
  return join(Uint8Array.of(op), u(parts.reduce((n, b) => n+b.length, 0)), ...parts);
}

const topics = ["/vehicle/motion", "/brakes/abs"];
const channels = join(...topics.map((topic, i) =>
  record(4, u(i+1,2), u(0,2), string(topic), string("json"), u(0,4))));
const head = join(magic,record(1,string(""),string("traxis")));
const stamp = (index: number) => u(origin + BigInt(index) * 100_000_000n);

function segment(part: number, first: number, last: number) {
  const chunks: Uint8Array[] = [];
  const indices: Uint8Array[] = [];
  let offset = head.length;
  let bursts = 0;
  for (let i = first; i <= last; i++) {
    const t = i/10;
    const time = stamp(i);
    function message(channel: number, value: object) {
      return record(5, u(channel,2), u(i,4), time, time, encoder.encode(JSON.stringify(value)));
    }
    const brake = Math.max(0, 1 - Math.abs(t-16)/1.5);
    const braking = Math.min(1, Math.max(0, (t-14.5)/3));
    const speed = 46 + 9*Math.sin(t/4) - 29*braking + 2.3*Math.max(0,t-20);
    const motion = message(1, {
      segment:part, speed_kph:+speed.toFixed(2), brake_pct:Math.round(100*brake), gear:"D",
      steering_deg:+(24*Math.sin(t/2)).toFixed(1),throttle_pct:brake ? 0 : (t>20 ? 31 : 12),
    });
    const abs = brake > 0 ? message(2, {slip_pct:Math.round(19*brake), pulse:i%2}) : null;
    if (abs) bursts++;
    const body = join(...(i === first ? [channels] : []), motion, ...(abs ? [abs] : []));
    const chunk = record(6, time, time, u(body.length), u(0,4), string(""), u(body.length), body);
    chunks.push(chunk);
    indices.push(record(8, time, time, u(offset), u(chunk.length), u(0,4), u(0), string(""),
      u(body.length), u(body.length)));
    offset += chunk.length;
  }
  const end = record(15, u(0,4));
  const counts = join(u(1,2), u(last-first+1), u(2,2), u(bursts));
  const stats = record(11, u(last-first+1+bursts), u(0,2), u(2,4), u(0,4), u(0,4),
    u(chunks.length,4), stamp(first), stamp(last), u(counts.length,4), counts);
  const footer = record(2, u(offset + end.length), u(0), u(0,4));
  return new File([join(head,...chunks,end,channels,stats,...indices,footer,magic)], "drive-0"+part+".mcap", {
    type:"application/octet-stream", lastModified:Number(origin / 1_000_000n) + last*100,
  });
}

export function sequenceFiles() {
  return [segment(1,0,90),segment(2,91,170),segment(3,200,300)];
}

export function labSequence() {
  return mcapSequence(sequenceFiles());
}
