# Format conformance vectors

Small, documented XVP packages that a reader must decode correctly — and corrupted ones it must
refuse. They are how a third-party implementation checks itself against the reference reader, and
how traxis keeps its own reader honest: `cargo test --workspace` runs them, and so does CI.

The byte-level contract of the *writer* lives next door in [`format/golden/`](../golden/): those
files assert that the encoder still produces the same bytes. The vectors here assert that a reader
reads them the right way.

## Running them

```sh
xvdata validate --conformance format/conformance
```

Every vector prints one line; the run exits with 0 only if all of them behave as recorded. A
vector that "behaves as recorded" is:

- **valid** — the reader decodes it and gets exactly the `summary` recorded in `expect.json`;
- **corrupt** — the reader rejects it, for a reason of the `error` class recorded in `expect.json`.

Your implementation does not need the same error types or messages. "Rejects with class X" means:
returns an error of that kind, without crashing, without hanging and without handing back data.

Without the CLI: read [`expect.json`](expect.json). Each vector lists its `identity` (byte count
and CRC32 of every file), so you can confirm you have the right bytes, then `check`, and the
expected outcome.

## Generated MCAP round trips

Run `python3 format/conformance/roundtrip.py /path/to/xvdata` with Python mcap and FFmpeg with AVC support. This generator uses a temporary directory. It exercises chunked and unchunked input (10 messages each), metadata and an attachment (5), and a mixed-resolution track (12). Both directory and single-file exports must preserve the full message multiset. Truncating or removing a declared companion must fail validation. This supplements the existing binary vectors without checking in recordings.

## Generated video page hints

Run from the repository root with the native release CLI, the synthetic drive generator dependencies and FFmpeg. Use a new temporary directory for every run. This scene repeats camera content across topics. Both containers must have the same groups and all referenced pages must match their SHA-256 digest. Omit `--require-duplicates` when checking an older package or independent cameras that have no shared pages.

```sh
out=$(mktemp -d)
python3 -B tests/synth/gen_drive.py "$out/input.mcap" --seconds 14 --cameras 9 --size 1920x1080
target/release/xvdata convert "$out/input.mcap" -o "$out/video" --video --codec avc --max-width 0
target/release/xvdata bundle "$out/video" -o "$out/video.xvp"
python3 -B format/conformance/video_pages.py "$out/video" --require-duplicates
python3 -B format/conformance/video_pages.py "$out/video.xvp" --require-duplicates
```

## Layout

```
format/conformance/
├── README.md        this file
├── expect.json      one entry per vector: what to run, what must come out
└── gen2/            vectors for format generation 2 (XVIDX002 / XVBLK002 / XVPAK002)
    ├── index.bin            the package index on its own
    ├── block-video.bin      a video block
    ├── block-state.bin      a state block with a cell table
    ├── package-dir/         the whole package as a directory
    ├── package.xvp          the same package as a single-file bundle
    └── corrupt/             inputs a reader must refuse
```

`gen2/index.bin`, the two block files and the files in `package-dir/` are the same bytes as in
`format/golden/`; `package.xvp` holds them in a zip. The package is tiny on purpose: one video
track (1 block, 2 GOPs, 4 frames), one state track (2 blocks, 6 messages on two channels) and one
dictionary. Everything is uncompressed, so a reader can be checked before it has any codec.

## The four checks

| check | input | what the reader has to do |
| --- | --- | --- |
| `index.decode` | `index.bin` | Parse the header and the tables into tracks, channels, schemas, blocks, GOPs, frames, dictionaries and file paths (spec §3). |
| `block.decode` | one block file | Parse the 96-byte header, verify its CRC, read the cell table if there is one, verify the payload CRC and, for an uncompressed block, decode every message (spec §5). |
| `package.validate` | a directory | `index.decode`, then the structural rules (`PackageIndex::validate`: ranges and counts), then every block's two CRCs with the pack files present, then read each block's messages, then check `manifest.json`: `format_version` is 2 and `index.size` is the size of `index.bin`. |
| `bundle.verify` | a `.xvp` file | Parse the zip central directory, verify every entry's CRC32, then treat the entries as a directory and run `package.validate` on them. The result must equal what `package-dir` gives, plus the list of entries. |

In the recorded summaries, ids and other small integers are JSON numbers; everything that can
exceed 2^53 — all nanosecond timestamps, sizes, offsets, bitrates — is a decimal **string**. CRCs
are 8 lowercase hex digits.

## Rejection classes

| class | meaning |
| --- | --- |
| `unexpected-eof` | The input ends before the structure it declares has been read. For a `.xvp`: no end-of-central-directory record. |
| `invalid-magic` | The magic bytes are wrong (`XVIDX002` / `XVBLK002`). |
| `unsupported-version` | `format_version` is a generation this reader does not support (3 in the vector). |
| `bad-header-length` | `header_length` is not 80 (index) or 96 (block). |
| `length-mismatch` | The index header's `index_length` differs from the size of the file. |
| `header-crc` | A block header's `header_crc32` does not match its first 92 bytes. |
| `payload-crc` | A block's `payload_crc32` does not match the uncompressed payload, or a zip entry's CRC32 does not match its data. |
| `inconsistent` | Everything parses, but the structures contradict each other — a track whose block range points past the block table, counts that do not add up. |
| `missing-entry` | The package has no `index.bin`. |
| `block.header_crc`, `block.payload_crc` | The same two CRC failures, met while validating a whole package. These are the error codes `xvdata validate <pkg>` prints. |
| `manifest.index_size` | `manifest.json` states a size for `index.bin` that is not its real size. |

## Vectors

Paths are relative to `gen2/`.

| id | path | check | expected | what it is |
| --- | --- | --- | --- | --- |
| `index` | `index.bin` | `index.decode` | reads | Minimal package index: one video track (1 block, 2 GOPs, 4 frames), one state track (2 blocks, 6 messages), one dictionary. |
| `block-video` | `block-video.bin` | `block.decode` | reads | Video block: two GOPs of two frames, no cell table; the payload CRC covers the stored bytes. |
| `block-state` | `block-state.bin` | `block.decode` | reads | State block: three messages on two channels, grouped into two cells, uncompressed. |
| `package-dir` | `package-dir` | `package.validate` | reads | The whole package as a directory: index.bin, manifest.json, one dictionary and two pack files. |
| `package-bundle` | `package.xvp` | `bundle.verify` | reads | The same package as a single-file .xvp (zip, stored, fixed entry order). It must decode to exactly what package-dir does. |
| `index-bad-magic` | `corrupt/index-bad-magic.bin` | `index.decode` | rejects: `invalid-magic` | Index whose magic is not XVIDX002. |
| `index-version-3` | `corrupt/index-version-3.bin` | `index.decode` | rejects: `unsupported-version` | Index header claiming format_version 3, which this reader does not know. |
| `index-header-length` | `corrupt/index-header-length.bin` | `index.decode` | rejects: `bad-header-length` | Index header_length is 81 instead of 80. |
| `index-length-mismatch` | `corrupt/index-length-mismatch.bin` | `index.decode` | rejects: `length-mismatch` | Index with its last five bytes cut off: index_length no longer matches the file size. |
| `index-truncated` | `corrupt/index-truncated.bin` | `index.decode` | rejects: `unexpected-eof` | Index cut short with index_length patched to match: the body ends in the middle of a record. |
| `block-bad-magic` | `corrupt/block-bad-magic.bin` | `block.decode` | rejects: `invalid-magic` | Block whose magic is not XVBLK002. |
| `block-bad-header-crc` | `corrupt/block-bad-header-crc.bin` | `block.decode` | rejects: `header-crc` | Block header edited (message_count) without updating header_crc32. |
| `block-bad-payload-crc` | `corrupt/block-bad-payload-crc.bin` | `block.decode` | rejects: `payload-crc` | One byte of an uncompressed payload flipped: the payload CRC no longer matches. |
| `block-truncated` | `corrupt/block-truncated.bin` | `block.decode` | rejects: `unexpected-eof` | Block cut off after 40 bytes, inside the header. |
| `package-bad-track-range` | `corrupt/package-bad-track-range` | `package.validate` | rejects: `inconsistent` | Package whose index says the state track has 9 blocks; only 2 exist. |
| `package-bad-payload-crc` | `corrupt/package-bad-payload-crc` | `package.validate` | rejects: `block.payload_crc` | Package with one byte flipped inside a stored block payload. |
| `package-bad-header-crc` | `corrupt/package-bad-header-crc` | `package.validate` | rejects: `block.header_crc` | Package with a block header edited and header_crc32 left as it was. |
| `package-bad-manifest` | `corrupt/package-bad-manifest` | `package.validate` | rejects: `manifest.index_size` | Package whose manifest.json states the wrong size for index.bin. |
| `bundle-no-index` | `corrupt/bundle-no-index.xvp` | `bundle.verify` | rejects: `missing-entry` | .xvp without an index.bin entry. |
| `bundle-bad-index` | `corrupt/bundle-bad-index.xvp` | `bundle.verify` | rejects: `invalid-magic` | .xvp whose index.bin entry has a bad magic. |
| `bundle-bad-entry-crc` | `corrupt/bundle-bad-entry-crc.xvp` | `bundle.verify` | rejects: `payload-crc` | .xvp with one data byte flipped: the zip entry's CRC32 no longer matches. |
| `bundle-truncated` | `corrupt/bundle-truncated.xvp` | `bundle.verify` | rejects: `unexpected-eof` | .xvp cut short, so the end-of-central-directory record is gone. |

## Changing them

The vectors are generated, never edited by hand:

```sh
cargo run -p xv-cli --example gen_conformance
```

The generator derives every file and every expected summary from the reference implementation,
then checks them against expectations written by hand in
`crates/xv-cli/src/conformance.rs` — which vectors must read, which must be rejected and with
which class, the counts a conforming reader must see, and that the bundle decodes to exactly what
the directory does. If the implementation and the hand-written expectations disagree, it refuses
to write anything: that is the signal that the *reader or writer changed behaviour*, and the
change needs a look before it becomes part of the format (see [the versioning policy](../../docs/versioning.md)).

Three tests in `xv-cli` guard the directory:

- the committed vectors pass against the committed `expect.json`;
- generating again reproduces the committed files byte for byte (so a decoder change that alters
  a vector cannot slip in without a regeneration);
- this README lists every vector.

Rules, per the versioning policy: a generation's directory is append-only. Never change or
remove a vector that a release already covers; add a new one instead and list it here. A new
format generation gets its own directory (`gen3/`) and leaves `gen2/` untouched.
