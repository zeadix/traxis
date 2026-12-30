import { bytesOf, type QueryRow } from "../timeline/queryStream";
import type { LifecycleInput, TargetObservation } from "./targetLifecycle";

const maxPayloadBytes = 4 * 1024 * 1024;

export class TargetPayloadReader {
  private readonly worker = new Worker(new URL("./targetPayload.worker.ts", import.meta.url), { type:"module" });

  constructor(private readonly signal: AbortSignal) {}

  close() { this.worker.terminate(); }

  use(encoding: string, schema: Uint8Array) {
    return this.request<boolean>({ encoding, schema }, [schema.buffer as ArrayBuffer]);
  }

  decode(rows: QueryRow[], input: LifecycleInput) {
    const transfers: ArrayBuffer[] = [];
    const payloads = rows.map(row => {
      if (row.size > maxPayloadBytes || row.base64 === undefined) return;
      const payload = bytesOf(row);
      transfers.push(payload.buffer as ArrayBuffer);
      return payload;
    });
    return this.request<TargetObservation[]>({ payloads, input }, transfers);
  }

  private request<T>(data: object, transfers: ArrayBuffer[]) {
    this.signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      const clean = () => {
        this.signal.removeEventListener("abort", cancel);
        this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
      };
      const cancel = () => {
        clean();
        reject(this.signal.reason);
      };
      const fail = (event: Event) => {
        clean();
        reject(new Error(event.type));
      };
      this.signal.addEventListener("abort", cancel, { once: true });
      this.worker.onmessage = (event: MessageEvent<{ value:T } | { error:string }>) => {
        clean();
        if ("error" in event.data) reject(new Error(event.data.error));
        else resolve(event.data.value);
      };
      this.worker.onerror = this.worker.onmessageerror = fail;
      try { this.worker.postMessage(data, transfers); }
      catch (error) { clean(); reject(error); }
    });
  }
}
