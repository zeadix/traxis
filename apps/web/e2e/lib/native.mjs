import {resolve} from "node:path";

// Cargo runs from apps/web. A relative CARGO_TARGET_DIR is relative to that cwd.
export function nativeBin(name) {
  const env = process.env;
  const override = name === "xvdata" ? env.XV_BIN : env.XV_AGENT;
  return override || resolve(env.CARGO_TARGET_DIR || "../../target", "debug", name + (process.platform === "win32" ? ".exe" : ""));
}
