/**
 * HEVC/H.264 码流配置工具：
 * - 参数集（VPS/SPS/PPS）长度前缀 NAL 流 -> hvcC（HEVCDecoderConfigurationRecord）
 *   / avcC（AVCDecoderConfigurationRecord），WebCodecs VideoDecoder.description 需要；
 * - 真实档位（profile/tier/level）从 SPS 头解析。
 */

export function lengthPrefixedToNals(bytes: Uint8Array): Uint8Array[] {
  const nals: Uint8Array[] = [];
  let pos = 0;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (pos + 4 <= bytes.length) {
    const len = dv.getUint32(pos, true); // 小端（xv-format 规范）
    pos += 4;
    if (pos + len > bytes.length) break;
    nals.push(bytes.subarray(pos, pos + len));
    pos += len;
  }
  return nals;
}

/** NAL 单元类型（HEVC：首字节 bit1..6） */
function hevcNalType(nal: Uint8Array): number {
  return (nal[0] >> 1) & 0x3f;
}
/** NAL 单元类型（H.264：首字节 bit0..4） */
function avcNalType(nal: Uint8Array): number {
  return nal[0] & 0x1f;
}

// Remove emulation prevention bytes before reading profile_tier_level.
// Only the SPS prefix up to bit_depth_chroma_minus8 is needed.
function parseHevcSps(sps: Uint8Array) {
  const data = new Uint8Array(Math.min(256, sps.length));
  let n = 0;
  for (let i = 2; i < sps.length && n < data.length; i++) {
    if (sps[i] === 3 && i >= 4 && sps[i - 2] === 0 && sps[i - 1] === 0) continue;
    data[n++] = sps[i];
  }
  const layers = (data[0] >> 1) & 7;
  if (n < 13 || layers > 6) throw Error("Invalid HEVC SPS");
  const profile = data[1];
  const ptl = data.subarray(1, 13);
  const space = ["", "A", "B", "C"][profile >>> 6];
  const tier = profile & 32 ? "H" : "L";
  let compatibility = 0;
  for (let i = 0; i < 32; i++) if (data[2 + (i >>> 3)] & (128 >> (i & 7))) compatibility += 2 ** i;
  const constraints = Array.from(data.subarray(6, 12));
  while (constraints.at(-1) === 0) constraints.pop();
  const codec = [
    "hev1",
    space + (profile & 31),
    compatibility.toString(16).toUpperCase(),
    tier + data[12],
    ...constraints.map((v) => v.toString(16).toUpperCase().padStart(2, "0")),
  ].join(".");
  // sub_layer_profile_present_flag and sub_layer_level_present_flag are
  // packed in the next two bytes (remaining flag positions are reserved).
  let bit = 13 * 8;
  if (layers) {
    bit += 16;
    for (let i = 0; i < layers; i++) {
      const flags = data[13 + (i >> 2)] >>> (6 - 2 * (i & 3));
      if (flags & 2) bit += 88;
      if (flags & 1) bit += 8;
    }
  }
  const read = () => {
    if (bit >= 8 * n) throw Error("Truncated HEVC SPS");
    const v = (data[bit >>> 3] >>> (7 - (bit & 7))) & 1;
    bit++;
    return v;
  };
  const ue = () => {
    let len = 0,
      v = 1;
    while (!read()) if (++len > 31) throw Error("Invalid HEVC Exp-Golomb value");
    while (len-- > 0) v = v * 2 + read();
    return v - 1;
  };
  ue(); // SPS id
  const chroma = ue();
  if (chroma === 3) read();
  ue();
  ue(); // luma dimensions
  if (read()) for (let i = 0; i < 4; i++) ue();
  const y = ue(),
    c = ue();
  if (chroma > 3 || y > 7 || c > 7) throw Error("Invalid HEVC chroma or depth");
  return { ptl, codec, chroma, y, c, layers: layers + 1, nested: data[0] & 1 };
}

export function hevcSpsCodec(sps: Uint8Array) {
  return parseHevcSps(sps).codec;
}

/** Read parameter sets once for both codec detection and decoder description. */
export function videoConfig(extradata: Uint8Array) {
  const nals = lengthPrefixedToNals(extradata);
  if (nals.length && avcNalType(nals[0]) === 7) {
    const sps = nals[0];
    const pps = nals.find(n => avcNalType(n) === 8);
    const codec = sps.length < 4 ? "avc1.42E01E" : "avc1." +
      Array.from(sps.subarray(1,4), n => n.toString(16).padStart(2, "0")).join("").toUpperCase();
    // AVCDecoderConfigurationRecord. Include the PPS count even if empty.
    const pos = 8 + sps.length;
    const out = new Uint8Array(pos + 1 + (pps ? 2 + pps.length : 0));
    const dv = new DataView(out.buffer);
    out.set([1,sps[1],sps[2],sps[3],0xff,0xe1]);
    dv.setUint16(6, sps.length);
    out.set(sps, 8);
    if (pps) {
      out[pos] = 1;
      dv.setUint16(pos+1, pps.length);
      out.set(pps,pos+3);
    }
    return {codec, description:out, optimizeForLatency:true};
  }
  const vps = nals.find((n) => hevcNalType(n) === 32);
  const sps = nals.find((n) => hevcNalType(n) === 33);
  const pps = nals.find((n) => hevcNalType(n) === 34);
  if (!sps) throw new Error("extradata 缺少 SPS（无法构造 hvcC）");
  const ptl = parseHevcSps(sps);

  // HEVCDecoderConfigurationRecord
  // configurationVersion(1) + profile_tier_level(12) + 4 + numOfArrays(1) + arrays
  const arrays = [vps, sps, pps].filter((n): n is Uint8Array => !!n);
  const out = new Uint8Array(arrays.reduce((size, n) => size + 5 + n.length, 23));
  const dv = new DataView(out.buffer);
  let p = 0;
  out[p++] = 1; // configurationVersion
  out.set(ptl.ptl, p);
  p += ptl.ptl.length;
  // min_spatial_segmentation_idc(12)+reserved(4)
  dv.setUint16(p, 0xf000, false);
  p += 2;
  out[p++] = 0xfc; // parallelismType(3)+reserved(5)
  out[p++] = 0xfc | (ptl.chroma & 0x3); // chromaFormat(2)+reserved(6)
  out[p++] = 0xf8 | ptl.y; // bitDepthLumaMinus8
  out[p++] = 0xf8 | ptl.c; // bitDepthChromaMinus8
  dv.setUint16(p, 0, false); // avgFrameRate
  p += 2;
  out[p++] = (ptl.layers << 3) | (ptl.nested << 2) | 3; // constantFrameRate(2)+numTemporalLayers(3)+temporalIdNested(1)+lengthSizeMinusOne(2)=3（4 字节前缀）
  out[p++] = arrays.length;
  for (const n of arrays) {
    out[p++] = 0x80 | hevcNalType(n);
    dv.setUint16(p, 1);
    dv.setUint16(p+2, n.length);
    p += 4;
    out.set(n, p);
    p += n.length;
  }
  return {codec:ptl.codec, description:out, optimizeForLatency:true};
}

/** xv-format 小端长度前缀 NAL 流 -> WebCodecs AVCC/HVCC 大端前缀流。 */
export function toBigEndianLengths(bytes: Uint8Array, exclusive = false) {
  // Only fresh worker transfers can be consumed in place. A shared packet
  // may have multiple readers, including another decoder after a failed seek.
  const out = exclusive && bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes : new Uint8Array(bytes);
  const dv = new DataView(out.buffer);
  for (let pos=0; pos<out.length;) {
    if (out.length-pos < 4) throw new RangeError("Truncated video NAL prefix");
    const length = dv.getUint32(pos, true);
    if (length > out.length-pos-4) throw new RangeError("Truncated video NAL payload");
    dv.setUint32(pos, length, false);
    pos += 4 + length;
  }
  return out;
}
