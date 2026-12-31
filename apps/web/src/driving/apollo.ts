/** For apollo.canbus.Chassis with no embedded FileDescriptorSet only.
 * The named enum fields are 21–23 in Apollo's common_msgs/chassis_msgs/chassis.proto.
 * A missing proto2 optional field must stay missing, even if it declares a default. */
export function decodeApollo(bytes: Uint8Array): Record<string, number> | undefined {
  if (!bytes.length || bytes.length > 4 * 1024 * 1024) return;
  let offset = 0;
  function varint(): number {
    let value = 0;
    for (let i = 0; i < 10; i++) {
      const byte = bytes[offset++];
      if (byte === undefined || (i === 9 && byte > 1)) throw Error();
      value += (byte & 127) * 2 ** (7 * i);
      if (byte < 128) return value;
    }
    throw Error();
  }
  const fields = ["driving_mode", "error_code", "gear_location"];
  const result: Record<string, number> = {};
  try {
    while (offset < bytes.length) {
      const tag = varint();
      if (tag < 8 || tag > 0xffffffff) return;
      const wire = tag & 7;
      const name = fields[(tag >>> 3) - 21];
      if (name && wire !== 0) return;
      if (wire === 0) {
        const value = varint();
        if (name) {
          if (value > 0x7fffffff) return;
          result[name] = value;
        }
      } else if (wire === 1) offset += 8;
      else if (wire === 5) offset += 4;
      else if (wire === 2) {
        const length = varint();
        offset += length;
      } else return;
      if (offset > bytes.length) return;
    }
    return result;
  } catch {
    // Do not expose any states from a truncated or malformed message.
    return;
  }
}
