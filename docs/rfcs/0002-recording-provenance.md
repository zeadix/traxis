- Start Date: 2026-12-26
- RFC: 0002
- Status: Proposed

# Summary

The converter records the source digest, source message count and conversion settings fingerprint. Optional MCAP records travel with the recording. The same checks apply to a directory and a standalone XVP file.

# Motivation

A valid CRC on an output block says nothing about omitted source messages. A path and modification time are insufficient to identify a cached conversion. An MCAP export should also recover attachments, channel metadata and top-level metadata.

# Guide-level explanation

Use `xvdata validate package.xvp --source recording.mcap` to check source identity alongside package validation. Use `xvdata bundle directory -o package.xvp` to gather a completed recording and its optional companion files. Choose a fresh destination. Device download supports byte ranges bound to a sealed version. A changed version requires a fresh download.

# Reference-level explanation

[Format section 6.4](../format-spec.md#64-转换来源与-mcap-附加记录) specifies the optional manifest fields and the exact bytes of `source-records.bin`. [Generated vectors](../../format/conformance/roundtrip.py) compare message multisets, including both clocks and sequence, and require rejection of missing or truncated declared companions. Source identity verification alone does not establish message equality. The independent MCAP round trip checks it for the generated cases.

## Drawbacks

Reading and hashing a complete source costs I/O. Retained attachments add bytes and can contain sensitive information. Review them before sharing a recording. Encoded-only video cannot reconstruct original message payloads.

## Rationale and alternatives

A single opaque companion avoids extracting attachment names as paths. A new block type would require every existing reader to understand the additional structure. The index and track encoding remain unchanged.

# Prior art

MCAP stores attachments and metadata as length-prefixed records, independent of its message stream.

# Unresolved questions

A future revision may provide selective attachment omission for explicitly redacted exports. Such an export must identify omitted data.

# Compatibility

Existing generation 2 recordings without these fields remain readable. A source identity check fails if the source digest is absent. Readers that ignore the optional companion cannot promise a complete export. This draft documents the implemented candidate and awaits project review.
