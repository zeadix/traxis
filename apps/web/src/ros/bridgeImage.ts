/** ROSBridge delivers the CompressedImage envelope as JSON, including a
 * base64 uint8[] (or a byte array on older bridges). Keep the original
 * envelope in the history and only unpack the selected frame on demand. */
export function isBridgeImage(channel: {encoding?: string; schemaName?: string}): boolean {
  return channel.encoding === "json" && /^sensor_msgs\/(?:msg\/)?CompressedImage$/.test(channel.schemaName ?? "");
}

function imageBytes(data: unknown): Uint8Array {
  if (typeof data === "string") {
    const native = (Uint8Array as unknown as {fromBase64?: (s: string) => Uint8Array}).fromBase64;
    if (native) return native(data);
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  if (!Array.isArray(data)) throw new Error("Missing ROSBridge image data");
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (!Number.isInteger(v) || v < 0 || v > 255) throw new Error("Invalid ROSBridge image byte");
    bytes[i] = v;
  }
  return bytes;
}

const png = [137, 80, 78, 71, 13, 10, 26, 10];

export function unpackBridgeImage(value: unknown) {
  const msg = value as {header?: {frame_id?: unknown}; data?: unknown; format?: unknown} | null;
  // compressedDepth includes an additional header and needs a different decoder.
  if (typeof msg?.format === "string" && /compressedDepth/i.test(msg.format))
    throw new Error("Unsupported ROSBridge depth image");
  const bytes = imageBytes(msg?.data);
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) &&
      !png.every((b, i) => bytes[i] === b)) throw new Error("Unsupported ROSBridge image");
  const id = msg?.header?.frame_id;
  return {bytes, frameId: typeof id === "string" ? id : ""};
}
