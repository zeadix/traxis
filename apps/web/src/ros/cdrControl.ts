// Small fixed ROS 2 wire types. Unknown types must never be sent as CDR.
export function encodePublication(type: string, value: unknown): Uint8Array | null {
  if (!value || typeof value !== "object") return null;
  if (type === "std_msgs/msg/String") {
    const data = (value as { data?: unknown }).data;
    if (typeof data !== "string" || data.includes("\0")) return null;
    const bytes = new TextEncoder().encode(data);
    const out = new Uint8Array(9 + bytes.length);
    out[1] = 1;
    new DataView(out.buffer).setUint32(4, bytes.length + 1, true);
    out.set(bytes, 8);
    return out;
  }
  const data = (value as { data?: unknown }).data;
  if (type === "std_msgs/msg/Bool") return typeof data === "boolean" ? Uint8Array.of(0, 1, 0, 0, +data) : null;
  if (["std_msgs/msg/Float32", "std_msgs/msg/Float64", "std_msgs/msg/Int32", "std_msgs/msg/UInt32"].includes(type)) {
    if (typeof data !== "number" || !Number.isFinite(data)) return null;
    const out = new Uint8Array(type.endsWith("64") ? 12 : 8);
    out[1] = 1;
    const view = new DataView(out.buffer);
    if (type.endsWith("Float64")) view.setFloat64(4, data, true);
    else if (type.endsWith("Float32")) {
      if (!Number.isFinite(Math.fround(data))) return null;
      view.setFloat32(4, data, true);
    } else {
      const unsigned = type.endsWith("UInt32");
      if (!Number.isInteger(data) || data < (unsigned ? 0 : -2147483648) || data > (unsigned ? 4294967295 : 2147483647))
        return null;
      if (unsigned) view.setUint32(4, data, true);
      else view.setInt32(4, data, true);
    }
    return out;
  }
  if (type !== "geometry_msgs/msg/Twist") return null;
  const twist = value as Record<string, Record<string, number>>;
  const out = new Uint8Array(52);
  const view = new DataView(out.buffer);
  out[1] = 1;
  let pos = 4;
  for (const name of ["linear", "angular"]) {
    for (const axis of ["x", "y", "z"]) {
      const v = twist[name]?.[axis] ?? 0;
      if (!Number.isFinite(v)) return null;
      view.setFloat64(pos, v, true);
      pos += 8;
    }
  }
  return out;
}

export function serviceRequest(type: string, args: Record<string, unknown>) {
  if (type === "std_srvs/srv/Trigger" && !Object.keys(args).length) return Uint8Array.of(0, 1, 0, 0, 0);
  if (type === "std_srvs/srv/SetBool" && typeof args.data === "boolean")
    return Uint8Array.of(0, 1, 0, 0, Number(args.data));
  return null;
}

export function serviceResult(data: Uint8Array) {
  if (data.length < 13 || data[0] !== 0 || data[1] > 1 || data[4] > 1) throw Error("Invalid CDR");
  const len = new DataView(data.buffer, data.byteOffset).getUint32(8, data[1] === 1);
  if (!len || len > data.length - 12 || data[len + 11] !== 0) throw Error("Invalid CDR string");
  return { success: !!data[4], message: new TextDecoder().decode(data.subarray(12, len + 11)) };
}
