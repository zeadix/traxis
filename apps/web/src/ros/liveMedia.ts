import { hevcSpsCodec } from "../codec-config.ts";

// Read only the byte, string and uint32 fields needed by CompressedVideo and
// RawAudio. Never expand a sample array into a JSON array of numbers.
function fields(input: Uint8Array, encoding: string, audio: boolean) {
  const result = new Map<number, number | Uint8Array>();
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  let pos = 0;
  const take = (n: number) => {
    if (pos + n > input.length) throw Error("Truncated media");
    const start = pos;
    pos += n;
    return input.subarray(start, pos);
  };
  if (encoding === "cdr") {
    if (input[0] !== 0 || input[1] !== 1) throw Error("Expected CDR_LE");
    pos = 12;
    const u32 = () => {
      pos = (pos + 3) & ~3;
      const x = view.getUint32(pos, true);
      pos += 4;
      return x;
    };
    const str = () => take(u32()).subarray(0, -1);
    if (audio) {
      result.set(2, take(u32()));
      result.set(3, str());
      result.set(4, u32());
      result.set(5, u32());
    } else {
      result.set(2, str());
      result.set(3, take(u32()));
      result.set(4, str());
    }
  } else if (encoding === "protobuf") {
    const uint = () => {
      let v = 0;
      for (let i = 0; i < 5 && pos < input.length; i++) {
        const b = input[pos++];
        v += (b & 127) * 2 ** (7 * i);
        if (b < 128) return v;
      }
      throw Error("Invalid varint");
    };
    while (pos < input.length) {
      const tag = uint();
      switch (tag & 7) {
        case 0:
          result.set(tag >>> 3, uint());
          break;
        case 2:
          result.set(tag >>> 3, take(uint()));
          break;
        case 1:
          take(8);
          break;
        case 5:
          take(4);
          break;
        default:
          throw Error("Invalid wire type");
      }
    }
  } else throw Error("Unsupported media encoding");
  const bytes = (field: number) => {
    const b = result.get(field);
    if (!(b instanceof Uint8Array)) throw Error("Missing media field");
    return b;
  };
  return {
    bytes,
    num: (field: number) => Number(result.get(field)),
    format: new TextDecoder().decode(bytes(audio ? 3 : 4)),
  };
}

export function pcmAudio(input: Uint8Array, encoding: string) {
  const f = fields(input, encoding, true);
  const samples = f.bytes(2),
    sampleRate = f.num(4),
    channels = f.num(5);
  const length = samples.length / (2 * channels);
  if (
    f.format !== "pcm-s16" ||
    !(channels >= 1 && channels <= 8 && sampleRate >= 8000 && sampleRate <= 96000) ||
    !Number.isInteger(length) ||
    length < 1 ||
    length > sampleRate * 5
  )
    throw Error("Invalid PCM");
  const buffer = new AudioBuffer({ numberOfChannels: channels, sampleRate, length });
  const view = new DataView(samples.buffer, samples.byteOffset, samples.length);
  for (let ch = 0; ch < channels; ch++) {
    const out = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) out[i] = view.getInt16(2 * (i * channels + ch), true) / 32768;
  }
  return buffer;
}

export function annexB(input: Uint8Array, encoding: string) {
  const f = fields(input, encoding, false);
  const hevc = ["h265", "hevc"].includes(f.format.toLowerCase());
  if (!hevc && f.format !== "h264") throw Error("Expected Annex B");
  const bytes = f.bytes(3);
  let key = false,
    codec = "";
  for (let i = 2; i + 1 < bytes.length; i++) {
    if (bytes[i] !== 1 || bytes[i - 1] || bytes[i - 2]) continue;
    if (hevc) {
      const type = (bytes[i + 1] >> 1) & 63;
      if (type === 33) codec = hevcSpsCodec(bytes.subarray(i + 1));
      if (type >= 16 && type <= 21) key = true;
      if (type < 32) break;
      continue;
    }
    const type = bytes[i + 1] & 31;
    if (type === 7 && i + 4 < bytes.length)
      codec = "avc1." + Array.from(bytes.subarray(i + 2, i + 5), (v) => v.toString(16).padStart(2, "0")).join("");
    if (type === 5) key = true;
    if (type === 1 || key) break;
  }
  return { bytes, key, codec };
}
