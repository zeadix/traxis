---
title: Format specification
outline: [2, 3]
---

| Item | Content |
| --- | --- |
| Version | 2 (FORMAT_VERSION = 2) |
| Status | Under implementation (reference implementations: `crates/xv-format`, `crates/xv-bundle`) |
| Reference tests | `format/golden/` (byte-exact writer vectors), `format/conformance/` (reader conformance vectors, `xvdata validate --conformance`), individual crate tests |

XVP (xvdata Package) is a replay package format designed for static HTTP distribution and local random access. Core idea: **all addressing information (block table / GOP table / frame table) is fixed offline into one small index file that can be downloaded as a whole, and compression happens only at the smallest independent units (cell/GOP)**.

## 1. Physical layout

The same logical package has two physical shells; `index.bin` is byte-identical in both:

### 1.1 Shell A: folder package (the primary form distributed via CDN/object storage)

```
<package>/
├── manifest.json        # written last (the sentinel that marks the package as published)
├── index.bin            # the main index, magic XVIDX002
├── .build-complete      # contents b"ok"
├── dicts/
│   └── dict-<track_id>.zdict
└── tracks/
    └── track-NNN-pack-NNNNN.bin   # magic XVPAK002
```

### 1.2 Shell B: single-file bundle (`.xvp` file)

A ZIP container, **store method (entries are not compressed)**, ZIP64 mandatory. Entry names correspond one-to-one to folder-package paths. Remote loading = HEAD for Content-Length -> Range request at an offset for the trailing central directory (≤128KB) -> Range request for `index.bin` -> from there addressing is identical to the folder package. Local access is mmap with zero decompression. Any monolithic compressed shell (tar.gz/deflate zip) is forbidden.

### 1.3 Identification (content-based; file extensions are only hints)

- A byte stream starting with `PK\x03\x04` that contains `manifest.json`/`index.bin` entries -> bundle
- A filesystem directory containing `index.bin` (magic `XVIDX002`) -> folder package
- JSON with `format:"xvlink"` -> pointer file (`{"format":"xvlink","version":1,"kind":"dir|bundle|remote","path"|"url","label"}`)
- `.xvp` is used for bundle files and for folder-package directory names; `.xvlink` is used for pointer files

### 1.4 Sidecar (files shipped alongside the package)

Small files distributed alongside the package; they are not part of the package's data. Their locations correspond one-to-one in the two shells:

| File | Content | Web-side use |
| --- | --- | --- |
| `annotations.json` | Review-point annotations (array) | Read in automatically when a package is opened; written back automatically when a local directory handle is available |
| `layout.json` | Workbench layout (v2, see §6.3) | The package's default layout |
| `robot.urdf` | Robot model (XML) | Model layer for the 3D panel |

- Folder package: placed in the package directory (`<package>/annotations.json`).
- Single-file bundle: an **entry of the same name** at the root; when opening remotely it is read by entry range, so the whole package does not have to be downloaded.
  - If present in the folder package, `write_bundle` carries it into the bundle (placed after `manifest.json`).
  - To add, remove, or modify sidecars after the fact, use `xvdata sidecar <pkg.xvp> list | get | set | rm`: only the central directory at the tail of the file is rewritten — a few KB regardless of package size. The old central directory and the replaced old versions stay in the file as dead data (readers only recognize the last central directory), so a package whose sidecars have been modified is no longer a byte-for-byte deterministic artifact (re-bundling restores that property).
  - If a write is interrupted midway, the file still contains the pre-change content: `<pkg>.journal` records the file length before the change, and the next modification truncates back to it first.
- If a single-file bundle lacks a `robot.urdf` entry, the web side falls back to a `robot.urdf` next to the package file (early convention).

## 2. Common conventions

- All multi-byte integers are **little-endian**; all times are nanoseconds (Unix epoch or device-relative clock)
- String = `u32 byte length + UTF-8 bytes`
- varint = unsigned LEB128; zigzag varint = varint of the zigzag-encoded value (signed numbers)
- CRC32 = IEEE (zlib CRC32, `crc32(b"123456789") == 0xCBF43926`)
- Track kind: 0=video 1=image 2=pointcloud 3=midrate 4=state
- Compression codes: 0=none 1=zstd 2=zstd+dictionary 3=meshopt 4=draco 5=per-message encoding (WebP/JXL etc.)
- Block flags: bit0 keyframe-start, bit1 single-message, bit2 has-cell-table
- Channels not assigned to a track have track_id = `0xFFFFFFFF`

## 3. index.bin (main index)

### 3.1 Header (80 bytes, magic `XVIDX002`)

| Offset | Type | Field |
| --- | --- | --- |
| 0 | 8B | magic `XVIDX002` |
| 8 | u16 | format_version = 2 |
| 10 | u16 | header_length = 80 |
| 12 | u64 | source_file_size (source MCAP size; 0 = non-file source) |
| 20 | u64 | start_time_ns |
| 28 | u64 | end_time_ns |
| 36 | u32 | track_count |
| 40 | u32 | block_count |
| 44 | u32 | channel_count |
| 48 | u32 | schema_count |
| 52 | u64 | gop_count |
| 60 | u64 | frame_count |
| 68 | u32 | dict_count |
| 72 | u64 | index_length (= total file size in bytes, self-check) |

### 3.2 Body (sequential encoding, in order after the header)

**Schema table** (deduplicated, ascending by schema_id): `u32 count`; each entry: `schema_id u16, name str, encoding str, data(u32 len + bytes)`. Schema data is passed through byte-for-byte from the source file (ros2msg/protobuf FileDescriptorSet etc.).

**Channel table** (ascending by channel_id): `u32 count`; each entry: `channel_id u16, topic str, schema_id u16, message_encoding str, track_id u32`.

**Track table** (ascending by track_id): `u32 count`; each entry:

```
track_id u32, kind u8
channel_ids: uvarint count + u16[]
block_first u32, block_count u32        # into the block table (absolute index)
gop_first u32, gop_count u32            # into the GOP table
frame_first u64, frame_count u64        # into the frame entry area
block_target_ms u32
declared_bitrate uvarint                # bytes/s
gop_ns u64                              # nominal GOP duration (video / image tracks)
codec str                               # "hevc"|"avc"|"av1"|"zstd"|"zstd-dict"|"meshopt"|"draco"|"webp"|"jxl"|""
codec_config str                        # JSON：crf/preset/gop/quant/scale/ffmpeg_version...
extradata u32 len + bytes               # avcC/hvcC (video tracks); empty = none
dict_id u32                             # 0 = no dictionary
```

**Block table**: `u32 count`; entries are encoded in sequence (**adjacent entries of the same track use deltas**; the first entry within a track is absolute):

```
track_id u32                            # carried explicitly on each record (for validation)
pack_path_id uvarint                    # absolute, into the file path table
pack_offset uvarint                     # delta within the track; absolute for the first record of a track or when the pack rolls over
block_length uvarint                    # absolute (total block bytes = header + cell table + payload + secondary index)
start_time_ns uvarint                   # delta within the track (relative to the previous record's end_time); absolute for the first
duration uvarint                        # end - start
message_count uvarint / uncompressed_size uvarint / stored_size uvarint   # absolute
compression u8 / flags uvarint / crc32 u32
```

**GOP table** (video/image tracks only; stored contiguously grouped by track, located via gop_first/gop_count in the track table). Each entry:

```
start_pts_ns uvarint    # delta within the track (relative to the previous GOP's start_pts); absolute for the first in a track
frame_count uvarint
pack_path_id uvarint    # absolute
pack_offset uvarint     # absolute (byte offset of the GOP payload inside the pack)
byte_length uvarint     # total GOP bytes
```

**Frame entry region** (contiguous, ordered by track and by GOP; the decoder consumes it group by group as track -> GOP -> frame_count):

```
Per frame:
  pts_delta uvarint     # first frame of a GOP: relative to that GOP's start_pts; later frames: relative to the previous frame's pts
  dts_minus_pts zigzag varint
  byte_offset uvarint   # first frame of a GOP: not stored, implied 0; later frames: delta from the previous frame
  byte_length uvarint   # this frame's bytes within the GOP payload
  flags u8              # bit0 keyframe (must be 1 for the first frame of a GOP)
```

**Dictionary table**: `u32 count`; each entry: `dict_id u32, file_path_ref uvarint, length uvarint`.

**File path table** (last): `uvarint count` + a list of strings (tracks/ and dicts/ are addressed in one unified space).

### 3.3 Frame payload encoding (video/image tracks)

Frame bytes = one access unit = several consecutive NAL units, each NAL preceded by `u32 length (little-endian) + NAL bytes`. The decoder configuration (avcC/hvcC) comes from the track table's extradata. A GOP payload = the frame bytes concatenated in frame-entry order.

## 4. Pack files (magic `XVPAK002`)

An 8-byte header `XVPAK002`, then blocks (`XVBLK002`) appended sequentially, no footer. A pack belongs to a single track; blocks do not span packs; the rollover target is 128 MiB; publishing goes through `.partial` + fsync + rename.

## 5. Block structure (magic `XVBLK002`)

### 5.1 Block header (96 bytes)

| Offset | Type | Field |
| --- | --- | --- |
| 0 | 8B | magic `XVBLK002` |
| 8 | u16 | format_version = 2 |
| 10 | u16 | header_length = 96 |
| 12 | u32 | track_id |
| 16 | u8 | flags |
| 17 | u8 | compression |
| 18 | u16 | reserved = 0 |
| 20 | u64 | start_time_ns |
| 28 | u64 | end_time_ns |
| 36 | u32 | message_count |
| 40 | u64 | uncompressed_size |
| 48 | u64 | stored_size |
| 56 | u64 | cell_table_offset (relative to block start; 0 = none) |
| 64 | u64 | cell_table_length |
| 72 | u64 | secondary_index_offset (relative to block start) |
| 80 | u64 | secondary_index_length |
| 88 | u32 | payload_crc32 |
| 92 | u32 | header_crc32 (CRC32 of the first 92 bytes of the block header) |

- `payload_crc32`: CRC32 of the uncompressed payload (cell tracks = the uncompressed bytes of the cells concatenated in order; video tracks = the stored payload)

### 5.2 Layout within a block

```
[block header 96B][cell table][payload][secondary index]
```

- **Video track block** = one or more complete GOPs; payload = length-prefixed NAL stream; `compression=0`; no cell table; secondary index omitted (the frame table is in index.bin)
- **Image track block** = per-message independent encoding (WebP/all-intra HEVC etc., compression=5), reusing the GOP/frame-table mechanism (every frame is a keyframe)
- **midrate/state track block** = cell structure
- **pointcloud track block** = per-message meshopt/Draco buffers (compression=3/4), or raw + zstd dictionary (lossless mode)

### 5.3 Cell table and payload (midrate/state tracks)

For non-video tracks the payload is grouped **by channel** into cells: messages within a cell are contiguous in time, come from a single channel, and are ≤64KiB uncompressed; each cell is compressed independently (optionally with the track dictionary), and the cells are concatenated in order into the payload region. The cell table is placed after the block header (so it can be fetched alone with a Range request):

```
cell_count uvarint
Per cell:
  channel_id u16
  message_count uvarint
  start_time_delta uvarint    # relative to the block's start_time
  duration uvarint
  uncompressed_size uvarint
  stored_size uvarint
  payload_offset uvarint      # delta between cells; absolute for the first (offset within the payload area)
```

**Message frames within a cell** (26-byte prefix):

```
channel_id u16, sequence u32, log_time_ns u64, publish_time_ns u64, data_len u32, data
```

**Secondary index** (at the end of the block; one entry per message for non-video tracks):

```
channel_id uvarint
log_time_delta uvarint      # relative to the block's start_time
cell_id uvarint
offset_in_cell uvarint      # absolute offset within the cell (to the start of the message prefix)
message_length uvarint      # bytes of data (not counting the 26-byte prefix)
flags uvarint
```

## 6. manifest.json (written last)

All u64 values are decimal strings. Fields:

```json
{
  "format_version": 2,
  "generator_version": "xvconvert 0.2.0",
  "source": { "file_size": "...", "fast_hash": "...", "full_sha256": "..." },
  "index": { "path": "index.bin", "size": "...", "sha256": "..." },
  "time": { "start_ns": "...", "end_ns": "..." },
  "tracks": [ { "track_id": 0, "kind": "video", "codec": "hevc",
                "codec_config": {...}, "channel_ids": [...], "block_target_ms": 500,
                "declared_bitrate": "...", "lossy": true } ],
  "conversion": { "argv": [...], "ffmpeg_version": "...", "xvdata_version": "..." },
  "package_bitrate": "...",
  "message_count": "...", "block_count": "...", "gop_count": "...", "frame_count": "..."
}
```

Lossy tracks must appear with `tracks[].lossy=true` and carry the full transcoding parameters (so the conversion stays traceable).

### 6.1 channels (added in v2.1, backward compatible)

The converter appends a `channels` array at the end of the manifest, giving the frontend channel metadata beyond index.bin (schema names do not enter the index binary, so the block format and golden fixtures stay unchanged):

```json
"channels": [ { "id": "62", "topic": "/planning/scene/objects",
                "message_encoding": "json", "schema_name": "foxglove.SceneUpdate",
                "paths": ["entities.0.cubes.0.color.r", "…"] } ]
```

- Readers must tolerate this field being missing (older manifests);
- On the wasm side it is injected via `XvpPackage::load_manifest`, and `channels_json` exposes it through the `schemaName`/`paths` fields;
- `paths` is a sample of numeric leaf paths from the first message of a json channel (≤32 entries, depth ≤8, in `"a.b.0.c"` form), used to pre-fill Plot paths; serde_json BTreeMap key order + array indices make the output deterministic.

### 6.2 Conversion-time precomputed fields (added in v2.2)

```json
"channels": [{
  "id": "62", "topic": "/planning/scene/objects", "message_encoding": "json",
  "schema_name": "foxglove.SceneUpdate",
  "paths": ["entities.0.cubes.0.color.r"],
  "summaries": [{ "path": "size", "min": 0, "max": 1024, "samples": 100 }],
  "recommendedPanel": "scene3d",
  "sceneBounds": [-0.9, -0.9, 0, 3.7, 0.9, 0]
}]
```

| Field | Description |
| --- | --- |
| `paths` | json numeric leaf paths (≤32, depth ≤8) |
| `summaries` | min/max/samples from uniform per-path sampling (≤100 points) -> zero-scan Plot preview |
| `recommendedPanel` | Recommended panel type (schema name first, falling back to topic/content heuristics) |
| `sceneBounds` | AABB of the SceneUpdate (lines/triangles points + cube pose sampling) -> automatic camera fitting |

All fields may be absent (compatibility with older packages); output is deterministic (BTreeMap order + fixed sampling step).

### 6.3 Layout distribution (layout.json / ?layout=)

The workbench layout (v2: outer singleton windows + inner panel canvas) can be serialized to JSON:

```json
{ "version": 2,
  "outerWindows": { "workspace": { "id": "workspace", "title": "工作区" } },
  "outerTree": { "type": "split", "direction": "row", "children": ["workspace", "settings"] },
  "inner": { "version": 1, "windows": { "plot-1": { "id": "plot-1", "type": "plot", "bindId": null, "title": "Plot" } }, "tree": "plot-1" } }
```

Priority: `?layout=<base64url|URL>` > localStorage `xv-layout:<pkg>` > `<pkg>/layout.json` > default seed.
base64url is encoded/decoded as UTF-8 (needed for Chinese titles).

### 6.4 Conversion provenance and additional MCAP records

[RFC 0002](https://github.com/zeadix/traxis/blob/main/docs/rfcs/0002-recording-provenance.md) defines optional information outside the existing index. Readers can still open packages that omit it.

- `source.full_sha256` is the SHA-256 digest of the entire input file in lowercase hexadecimal. `source.message_count` is a decimal string counting input messages independently of the top-level output count. Readers compare `source.recipe` values to distinguish converter versions and options without deriving a recipe themselves.
- `source.channel_metadata` maps decimal channel IDs to the original string key-value pairs. For additional records, `source.auxiliary_sha256` stores the lowercase hexadecimal SHA-256 digest of `source-records.bin` at the package root. A preview resolves this file relative to its own manifest.
- The file contains top-level Attachment and Metadata records from the MCAP data section in source order. Each record preserves its opcode, eight-byte little-endian length and original bytes. The file has no magic bytes, index, separators or alignment padding. Never use attachment names as paths. When a digest is present, report an error if the file is missing, truncated or fails verification.
- Directory packages and bundles contain identical auxiliary bytes. Verifying provenance requires the complete original input and its recorded digest. Restoring individual messages requires the original messages. Tracks containing only transcoded frames cannot restore them.

### 6.5 Optional hints for duplicate video pages

The native converter can write `videoPages` in the manifest as described in [RFC 0003](https://github.com/zeadix/traxis/blob/main/docs/rfcs/0003-shared-video-pages.md). Each track retains all of its video bytes. Directory packages and bundles share the same table format. Readers without these hints or support for them follow the ordinary index.

- Each key is the lowercase hexadecimal SHA-256 digest of a complete page. Its value lists at least two `[relative pack path, page number]` pairs. Pages are 65,536 bytes, numbered from zero within each pack, including within a bundle entry. Only full pages entirely inside a GOP payload qualify. Skip page zero, headers and partial pages. Each location is unique, with at most 4,096 locations per table.
- Reuse only data already requested from the same recording. Verify page length and digest against the manifest. Keep separate indexes, clocks, headers and decoders for each track. Hints must never open additional resources or bypass integrity checks on the original pack.
- If the table is invalid, the feature is unavailable or reuse fails, read from the original track. For unread target pages, correctness depends on the publisher's manifest. Before publishing, verify every location with the [conformance checker](https://github.com/zeadix/traxis/blob/main/format/conformance/video_pages.py). Hints add a small amount of manifest data without changing video bitrate.

## 7. XVP streaming realtime protocol (XVP/1)

In realtime scenarios (direct ROS connection, watching the robot while it records), XVP is transported in **streaming** form: it shares the block format with offline packages (XVBLK002 bytes are exactly identical), but the index uses **append-only deltas** instead of a one-shot snapshot.

> Design goal: **one and the same reader** for realtime and offline. `XvpPackage` (offline) and the streaming reader share `BlockHeader::decode` / `decode_cell_table` / `read_channel_messages`; there is no second decoding path.

### 7.1 Transport layer

WebSocket binary frames; every message is:

```text
[u8 op][u32 payload_len][payload]
```

| Direction | op | Name | Payload |
|---|---|---|---|
| C→S | 1 | HELLO | `{version u16, pkg_id str, since_index_seq u64}` |
| C→S | 2 | SUBSCRIBE | `{channel_ids u16[], t0 u64, t1 u64}` (t1=0 means follow the latest) |
| C→S | 3 | SEEK | `{t u64}` |
| C→S | 4 | UNSUBSCRIBE | `{channel_ids u16[]}` |
| C→S | 5 | PING | `{}` |
| S→C | 16 | HELLO_ACK | `{pkg_id str, start_ns u64, end_ns u64, live bool}` |
| S→C | 17 | INDEX_DELTA | One or more §7.2 records (raw bytes) |
| S→C | 18 | BLOCK | `{pack_path_id u64, offset u64, block bytes}` |
| S→C | 19 | STATUS | `{state: 0=live,1=ended,2=error, detail str}` |

**The `block bytes` of BLOCK are exactly an XVBLK002 block from the offline block files** — on-demand loading plus frustum/budget culling happen on the client; the server only filters channels by the subscription set.

### 7.2 Delta index XVIDXS001

File header (12 bytes):

```text
"XVIDXS01"            ; 8-byte magic
u16 version = 1
u16 header_len = 12
```

Then a sequence of records, each:

```text
[u8 op][u32 payload_len][payload]
```

| op | Name | Payload |
|---|---|---|
| 1 | ADD_SCHEMA | `u16 schema_id, str name, str encoding, bytes data` |
| 2 | ADD_CHANNEL | `u16 channel_id, str topic, str message_encoding, u16 schema_id, u32 track_id` |
| 3 | ADD_TRACK | `u32 track_id, u8 kind` |
| 4 | ADD_BLOCK | `u32 track_id, u64 pack_path_id, u64 pack_offset, u64 block_length, u64 start_time_ns, u64 end_time_ns, u64 message_count, u64 uncompressed_size, u64 stored_size, u8 compression, u64 flags, u32 crc32` |
| 5 | ADD_FILE | `str path` (when a pack file first appears) |
| 6 | SET_TIME | `u64 start_ns, u64 end_ns` |
| 7 | ADD_GOP | `u64 start_pts_ns, u64 frame_count, u64 pack_path_id, u64 pack_offset, u64 byte_length` |
| 8 | ADD_FRAME | `u64 pts_ns, u64 dts_ns, u64 byte_offset, u64 byte_length, u8 flags` |

**str / bytes** encoding: `u32 len` + UTF-8/raw bytes (little-endian, no alignment padding).

**Replay semantics** (`xv_format::stream_index::replay`):

- Deltas are applied in order to build a `PackageIndex` (**equivalent** to the offline index; the two interoperate)
- **Truncation tolerance**: an incomplete trailing record is dropped and counted in `skipped`, without an error (a streaming connection can break at any moment)
- **Automatic track creation**: when ADD_BLOCK encounters an unknown track, the track is created on the fly (in streaming, track metadata may arrive later)
- When a schema/channel with the same id appears again, it **overwrites** the previous one (supports re-sending after reconnect)

**Why not a full snapshot**: tens of thousands of blocks per hour make re-sending a snapshot O(n²); deltas are O(1) per block, and after a reconnect only the deltas after `since_index_seq` are needed.

### 7.3 Relation to the offline package

| Form | Index | Blocks | Reader |
|---|---|---|---|
| Offline folder package / bundle | `index.bin` (XVIDX002, snapshot) | XVBLK002 | `XvpPackage` |
| Live stream | `XVIDXS001` (append-only) | XVBLK002 (identical bytes) | Streaming reader (same block decoding) |
| Recording to disk | XVIDXS001 is written while recording; an XVIDX002 snapshot can be synthesized after the session ends | same | either reader works |

**Readable after an interrupted recording**: because the index is append-only, the part already written can still be replayed and opened after the process is killed.

## 8. Determinism

The no-transcoding path must be byte-for-byte reproducible:

- index/pack/block encoding contains no timestamps, no random values, and no hash-table iteration order (ordered structures throughout)
- The bundle's ZIP timestamps are fixed (DOS time 1980-01-01), the store method is used, and the entry order is fixed (`index.bin` -> `dicts/*` -> `tracks/*` -> `manifest.json`)
- Same input with the same parameters -> byte-identical output (asserted by hash checks in CI)

## 9. Validation and fault tolerance

- Block header CRC / payload CRC / index `index_length` self-check; ZIP entry CRC (standard tools can verify it independently)
- Corrupt blocks: skipped and reported precisely (time range + offset) without interrupting playback of the rest of the package
- The decoder does not panic on any byte input (guaranteed by fuzzing)

## 10. Change log

| Version | Change |
| --- | --- |
| 2 | Initial version: dual shells, cell structure, GOP/frame tables, dictionaries, delta index |
