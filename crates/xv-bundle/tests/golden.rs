//! bundle 黄金向量回归：当前写入器输出必须与 format/golden/bundle.xvp 逐字节一致。

use std::path::PathBuf;
use xv_bundle::{BundleReader, BundleWriter};
use xv_format::fixtures::golden_package;
use xv_format::{BlockHeader, PackageIndex};

fn golden_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../format/golden")
}

fn golden_bundle() -> Vec<u8> {
    let g = golden_package();
    let mut w = BundleWriter::new();
    w.add("index.bin", &g.index_bytes).unwrap();
    w.add(
        "dicts/dict-001.zdict",
        &g.files
            .iter()
            .find(|(n, _)| n == "dicts/dict-001.zdict")
            .unwrap()
            .1,
    )
    .unwrap();
    for (name, data) in &g.files {
        if name.starts_with("tracks/") {
            w.add(name, data).unwrap();
        }
    }
    w.add(
        "manifest.json",
        br#"{"format_version":2,"note":"golden bundle"}"#,
    )
    .unwrap();
    w.finish().unwrap()
}

#[test]
fn bundle_bytes_stable() {
    let expected = std::fs::read(golden_dir().join("bundle.xvp"))
        .expect("golden vector bundle.xvp 缺失（先运行 xv-bundle 的 gen_golden）");
    assert_eq!(golden_bundle(), expected, "bundle.xvp 编码输出变化");
}

#[test]
fn golden_bundle_end_to_end() {
    let bytes = std::fs::read(golden_dir().join("bundle.xvp")).unwrap();
    let reader = BundleReader::parse(&bytes).unwrap();
    assert_eq!(reader.verify_all().unwrap(), 5);

    // index.bin 条目可解码，且与目录外壳向量（index.bin）逐字节一致 -> 双外壳等价
    let index_bytes = reader.entry_data("index.bin").unwrap();
    let dir_index = std::fs::read(golden_dir().join("index.bin")).unwrap();
    assert_eq!(index_bytes, &dir_index[..]);

    let idx = PackageIndex::decode(index_bytes).unwrap();
    assert_eq!(idx.tracks.len(), 2);
    assert_eq!(idx.gops.len(), 2);
    assert_eq!(idx.frames.len(), 4);

    // 视频块经条目偏移读回可解码
    let e = reader
        .entry("tracks/track-000-pack-00000.bin")
        .unwrap()
        .clone();
    let block = idx.blocks[0].clone();
    let bytes = reader
        .entry_slice(&e, block.pack_offset, block.block_length)
        .unwrap();
    let header = BlockHeader::decode(bytes).unwrap();
    assert_eq!(header.track_id, 0);
    assert_eq!(header.message_count, 4);
}
