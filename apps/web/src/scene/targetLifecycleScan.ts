import { lifecycleEncoding } from "./lifecycleEncoding";
import type { DataSource } from "../datasource";
import type { Channel } from "../review";
import { AuditLimit } from "../timeline/eventAudit";
import { bytesOf, queryBatches } from "../timeline/queryStream";
import { pages, prepareDense } from "../timeline/scanEvents";
import { LifecycleLimit, TargetLifecycle, type LifecycleInput } from "./targetLifecycle";
import { TargetPayloadReader } from "./targetPayload";

const maxMessages = 250_000;
const maxBytes = 128 * 1024 * 1024;
const maxSpans = 10_000;
const maxParts = 512;
const decoder = new TextDecoder("utf-8", { fatal:true });

export async function scanTargetLifecycle(ds: DataSource, channels: Channel[], channel: Channel, input: LifecycleInput,
    signal: AbortSignal, progress: (messages:number) => void) {
  const target = new TargetLifecycle(input);
  let payloads: TargetPayloadReader | undefined;
  let messages = 0, bytes = 0, partCount = 0, matchingParts = 0;
  let boundary = 0n, limited = false;
  const encoding = channel.encoding.toLowerCase();
  try {
    for await (const part of pages(ds, channels, signal)) {
      if (partCount >= maxParts) throw new LifecycleLimit();
      partCount++;
      const source = part.ds;
      const candidates = part.channels.filter(item => item.topic === channel.topic);
      const current = candidates.length === 1 ? candidates[0] : undefined;
      if (!current || !lifecycleEncoding(current) || current.encoding.toLowerCase() !== encoding ||
          current.schemaName !== channel.schemaName) {
        target.skip();
        continue;
      }
      if (encoding !== "json") {
        const schema = source.target_schema?.(current.id);
        if (!schema || !await (payloads ??= new TargetPayloadReader(signal)).use(encoding, schema)) {
          target.skip();
          continue;
        }
      }
      matchingParts++;
      await prepareDense(source, current.id, signal);
      const {startNs, endNs} = source.info;
      // Index epochs cross the safe integer boundary in the JS query API.
      // Read an enclosing range and keep the exact nanoseconds from each row.
      boundary = BigInt(Math.trunc(Math.max(0, endNs - 4096)));
      for await (const batch of queryBatches(source, current.id, Math.max(0, startNs - 4096), endNs + 4096, "", signal)) {
        // Keep the decode work bounded even when one timestamp contains
        // thousands of rows. A range lookup would return the same record
        // repeatedly here, so each row's bytes go directly to the decoder.
        for (let start = 0; start < batch.rows.length; start += 128) {
          signal.throwIfAborted();
          const rows = batch.rows.slice(start, start + 128);
          const observations = encoding === "json" ? undefined : await payloads!.decode(rows, input);
          for (const [index,row] of rows.entries()) {
            if (messages >= maxMessages || bytes + row.size > maxBytes || target.spans.length >= maxSpans) throw new LifecycleLimit();
            if (observations) {
              target.appendObservation(row.ns, observations[index]);
            } else {
              let value = row.value;
              if (row.base64 !== undefined) {
                try { value = JSON.parse(decoder.decode(bytesOf(row))); }
                catch { value = undefined; }
              }
              target.append(row.ns, value);
            }
            messages++;
            bytes += row.size;
          }
        }
        progress(messages);
      }
    }
  } catch (error) {
    if (!(error instanceof LifecycleLimit || error instanceof AuditLimit)) throw error;
    limited = true;
  } finally {
    payloads?.close();
  }
  signal.throwIfAborted();
  // A segment with no matching schema leaves an unknown interval. Label
  // incomplete coverage and avoid claiming a synthetic disappearance.
  const complete = !limited && partCount > 0 && partCount === matchingParts;
  target.finish(boundary, limited ? "limit" : "end");
  return { target, messages, bytes, partCount, matchingParts, complete, limited };
}
