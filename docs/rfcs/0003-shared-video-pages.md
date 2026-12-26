- Start Date: 2026-12-26
- RFC: 0003
- Status: Proposed

# Optional reuse of identical video pages

## Motivation

A camera relay may publish the same encoded stream on several topics. Each XVP track needs its own timestamps, headers, frame index and decoder. Sharing a track based on a name, size or CRC could substitute the wrong image. Generic transport compression offers little on high-entropy H.264 streams.

## Design

Add an optional `videoPages` object to the generation 2 manifest. Each lowercase SHA-256 key describes two or more identical, complete 65,536-byte pages of encoded video. Locations are pairs of a pack path and a zero-based page number within that pack. Identify complete pages inside GOP payloads at write time. The writer limits both its search table and published references, omits empty hints and retains every original byte. Index and pack encodings stay unchanged.

The sparse reader may join concurrent requests for the same digest within a single recording. A receiver must verify the length and SHA-256 of any bytes it shares, keep track-specific metadata and decoding separate, and fall back to the original ranges if sharing fails. A hint cannot introduce a network request, select a new resource or override the active package. Older clients ignore the field. Browsers without Web Crypto continue using normal ranges.

## Costs and alternatives

The hints cost manifest space and a bounded hashing pass during packing. Independent natural images may have no matches. Repeated pages smaller than the sharing unit and unaligned duplicates do not qualify. Replacing a GOP with a reference would break older readers. The optional table leaves the ordinary independent random-access path available. See the [generated checks](../../format/conformance/video_pages.py).
