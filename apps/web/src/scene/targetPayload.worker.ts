import init, { TargetPayloadDecoder } from "../convert-pkg/xv_convert_wasm.js";
import { inspectTargetValue, type LifecycleInput, type TargetObservation } from "./targetLifecycle";

type Request = { encoding: string; schema: Uint8Array } |
  { payloads: (Uint8Array | undefined)[]; input: LifecycleInput };

let decoder: TargetPayloadDecoder | undefined;

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if ("schema" in data) {
      await init();
      decoder?.free();
      decoder = undefined;
      try { decoder = new TargetPayloadDecoder(data.encoding, data.schema); }
      catch { /* A broken or unsupported definition is an unknown interval. */ }
      self.postMessage({ value: !!decoder });
      return;
    }
    const values = data.payloads.map((payload): TargetObservation => {
      if (payload === undefined) return { kind:"invalid" };
      try { return inspectTargetValue(data.input, JSON.parse(decoder!.decode(payload))); }
      catch { return { kind:"invalid" }; }
    });
    self.postMessage({ value:values });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
