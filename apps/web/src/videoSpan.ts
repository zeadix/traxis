import type { XvpPackage } from "./wasm";

type Span = { path: string; offset: number; length: number };
type Index = Pick<XvpPackage, "gop_range_for_frame" | "frame_range_for_frame" | "gop_first_frame">;

// Keep video_frame's GOP bounds check when using video_frame_alone. The latter
// reads just the requested bytes but trusts the offsets stored in the index.
export function videoSpan(index: Index, first: number) {
  const group: Span = JSON.parse(index.gop_range_for_frame(first));
  const end = group.offset + group.length;
  function frame(i: number): Span {
    const part: Span = JSON.parse(index.frame_range_for_frame(i));
    if (!group.path || part.path !== group.path || !Number.isSafeInteger(end) ||
        !Number.isSafeInteger(part.offset) || !Number.isSafeInteger(part.length) ||
        part.length < 0 || part.offset < group.offset || part.offset + part.length > end)
      throw new RangeError("Invalid video frame range");
    return part;
  }
  function through(last: number) {
    if (last < first || last - first > 127 || index.gop_first_frame(first) !== index.gop_first_frame(last))
      return group;
    // Include dependencies in decode order even when offsets aren't monotonic.
    let start = end, stop = group.offset;
    for (let i = first; i <= last; i++) {
      const part = frame(i);
      start = Math.min(start, part.offset);
      stop = Math.max(stop, part.offset + part.length);
    }
    return {path:group.path, offset:start, length:stop - start};
  }
  function batch(count: number, trackEnd: number) {
    const last = first + Math.min(count, 16) - 1;
    if (last < first || last >= trackEnd || index.gop_first_frame(last) !== index.gop_first_frame(first))
      return undefined;
    return through(last);
  }
  return {frame, through, batch};
}

// A paused IDR may have brought its first delta into the same sparse page.
// On Play, let that delta reach the decoder immediately instead of waiting
// for the next page. Conversely, transfer a longer prefix in one RPC when
// doing so needs no extra pages. Pause, seek and normal reads never opt in.
export function startupCount(
  index: Pick<XvpPackage, "missing_pages">,
  span: ReturnType<typeof videoSpan>,
  first: number,
  count: number,
  trackEnd: number,
  through: number,
  reseed: boolean,
) {
  const minimum = reseed ? 2 : 1;
  const limit = through - first + 1;
  if (!Number.isInteger(limit) || limit < count || limit > 7 || minimum >= count) return count;
  const wanted = span.batch(count, trackEnd);
  if (!wanted) return count;
  const missing = (s: Span) => index.missing_pages(s.path, s.offset, s.length);
  const required = missing(wanted);
  if (required !== "[]") {
    const early = span.batch(minimum, trackEnd);
    // Even if the first delta is cold, a later delta may require another
    // page. Do not make the first display wait on that second request.
    if (early && missing(early) !== required) return minimum;
  }
  // A later frame can straddle the next page. Send the longest usable
  // prefix of the current pages, even when the full batch does not fit.
  // Count both the span and the packet bytes (offsets may overlap).
  if (limit === count) return count;
  try {
    if (!span.batch(limit, trackEnd)) return count;
    let start = wanted.offset, end = start + wanted.length, bytes = 0;
    for (let i = 0; i < limit; ++i) {
      const part = span.frame(first + i);
      bytes += part.length;
      if (i < count) continue;
      start = Math.min(start, part.offset);
      end = Math.max(end, part.offset + part.length);
      if (Math.max(bytes, end - start) > 1024 * 1024 ||
          index.missing_pages(wanted.path, start, end - start) !== required) return i;
    }
    return limit;
  } catch { return count; } // Only optional metadata failed validation.
}

type ResidentIndex = Pick<XvpPackage, "frame_first" | "frame_count" | "gop_first_frame" |
  "peek_video_keyframe" | "frame_pts">;

// Read only a complete resident keyframe, including the loop start. Unlike a demand
// read this must not move the sparse playhead, evict pages or initiate I/O.
export function residentKey(index: ResidentIndex, track: number, i: number) {
  const first = index.frame_first(track);
  if (i < first || i >= first + index.frame_count(track) || index.gop_first_frame(i) !== i) return;
  const bytes = index.peek_video_keyframe?.(i);
  if (bytes) return {bytes, pts:index.frame_pts(i), isKey:true};
}
