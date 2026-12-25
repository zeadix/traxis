//! 黄金向量回归：当前编码器输出必须与 format/golden/ 中已提交文件逐字节一致。
//! 失败 = 规范变更，必须显式 `cargo run -p xv-format --example gen_golden`
//! 重新生成并在 format-spec.md 登记变更。

use std::path::PathBuf;
use xv_format::fixtures::golden_package;

fn golden_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../format/golden")
}

fn read(path: &str) -> Vec<u8> {
    std::fs::read(golden_dir().join(path))
        .unwrap_or_else(|e| panic!("golden vector {path} 缺失（先运行 gen_golden）：{e}"))
}

#[test]
fn index_bytes_stable() {
    let g = golden_package();
    assert_eq!(g.index_bytes, read("index.bin"), "index.bin 编码输出变化");
}

#[test]
fn block_bytes_stable() {
    let g = golden_package();
    assert_eq!(g.video_block, read("block_video.bin"), "视频块编码输出变化");
    assert_eq!(
        g.state_block,
        read("block_state.bin"),
        "state 块编码输出变化"
    );
}

#[test]
fn pack_files_stable() {
    let g = golden_package();
    for (name, data) in &g.files {
        let expected = read(&format!("pkg/{name}"));
        assert_eq!(data, &expected, "pack 文件 {name} 编码输出变化");
    }
}

#[test]
fn golden_index_round_trip() {
    // 向量文件本身可解码且与构造器结构一致（双保险）
    let bytes = read("index.bin");
    let idx = xv_format::PackageIndex::decode(&bytes).unwrap();
    let g = golden_package();
    assert_eq!(idx, g.index);
}

#[test]
fn golden_block_decodable() {
    let header = xv_format::BlockHeader::decode(&read("block_state.bin")).unwrap();
    assert_eq!(header.track_id, 1);
    assert_eq!(header.message_count, 3);
    let cells = xv_format::decode_cell_table(
        &read("block_state.bin")[header.cell_table_offset as usize..]
            [..header.cell_table_length as usize],
        header.start_time_ns,
    )
    .unwrap();
    assert_eq!(cells.len(), 2);
    let payload_start = (header.cell_table_offset + header.cell_table_length) as usize;
    let payload =
        &read("block_state.bin")[payload_start..payload_start + header.stored_size as usize];
    let messages = xv_format::decode_messages(
        &payload[cells[0].payload_offset as usize..][..cells[0].uncompressed_size as usize],
    )
    .unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0].channel_id, 11);
}
