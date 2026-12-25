//! v1 读取器集成测试：对着 v1 playback 包（目录包）核对结构。
//!
//! v1 是早先的工具产出的格式，仓库里没有能生成它的东西，也没有可以公开的样本。设 `XV_TEST_V1_PACKAGES`
//! 指向一个目录，它的每个子目录（含 index.bin）当一个 v1 包，逐个核对；没设就跳过。
//!
//! 核对的都是不依赖具体录制的不变量：索引能解、通道引用的轨存在、块不越出所在的 pack、
//! 块头与索引对得上、消息解得出来且条数守恒、二级索引与消息一一对应、坏索引被拒绝。

use std::path::{Path, PathBuf};
use xv_playback1::*;

/// `XV_TEST_V1_PACKAGES` 目录下的各个包（含 index.bin 的子目录）；没设或目录不在就是空的。
fn packages() -> Vec<PathBuf> {
    let Some(root) = std::env::var_os("XV_TEST_V1_PACKAGES") else {
        eprintln!("跳过：没设 XV_TEST_V1_PACKAGES（放 v1 playback 包的目录）");
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(&root) else {
        eprintln!("跳过：目录不存在：{}", Path::new(&root).display());
        return Vec::new();
    };
    let mut out: Vec<PathBuf> = entries
        .map(|e| e.unwrap().path())
        .filter(|p| p.join("index.bin").is_file())
        .collect();
    out.sort();
    out
}

fn read_block_bytes(dir: &Path, idx: &Package1Index, block: &Block1Record) -> Vec<u8> {
    let pack_path = &idx.pack_paths[block.pack_path_id as usize];
    let pack = std::fs::read(dir.join(pack_path)).unwrap();
    let start = block.pack_offset as usize;
    pack[start..start + block.block_length as usize].to_vec()
}

#[test]
fn packages_are_structurally_consistent() {
    for dir in packages() {
        eprintln!("核对 {}", dir.display());
        let idx = Package1Index::decode(&std::fs::read(dir.join("index.bin")).unwrap()).unwrap();
        assert!(idx.source_file_size > 0);
        assert!(idx.end_time_ns >= idx.start_time_ns);
        assert!(!idx.channels.is_empty() && !idx.tracks.is_empty() && !idx.blocks.is_empty());
        // 通道引用的轨：要么在轨表里，要么是「未入轨」
        for c in &idx.channels {
            assert!(
                c.track_id == UNASSIGNED_TRACK1
                    || idx.tracks.iter().any(|t| t.track_id == c.track_id),
                "通道 {} 引用了不存在的轨 {}",
                c.topic,
                c.track_id
            );
        }
        // 每个块都在它所在的 pack 里，块头、消息、二级索引互相对得上
        let mut messages_total: u64 = 0;
        for b in &idx.blocks {
            let pack_path = &idx.pack_paths[b.pack_path_id as usize];
            let pack_len = std::fs::metadata(dir.join(pack_path)).unwrap().len();
            assert!(
                b.pack_offset + b.block_length <= pack_len,
                "块越出 {}",
                pack_path
            );
            let block_bytes = read_block_bytes(&dir, &idx, b);
            let header = Block1Header::decode(&block_bytes).unwrap();
            assert_eq!(header.track_id, b.track_id);
            assert_eq!(u64::from(header.message_count), b.message_count);
            assert_eq!(header.compression, b.compression);
            assert!(
                header.compression == COMPRESSION1_ZSTD || header.compression == COMPRESSION1_NONE
            );

            let messages = decode_block_messages(&block_bytes).unwrap();
            assert_eq!(
                messages.len() as u64,
                b.message_count,
                "解出的消息条数与索引不一致"
            );
            messages_total += messages.len() as u64;

            if header.secondary_index_length > 0 {
                let secondary = decode_secondary1(
                    &block_bytes[header.secondary_index_offset as usize..]
                        [..header.secondary_index_length as usize],
                    header.start_time_ns,
                )
                .unwrap();
                assert_eq!(secondary.len() as u32, header.message_count);
                assert_eq!(secondary.len(), messages.len());
                // 未压缩负载里的偏移只增不减
                for w in secondary.windows(2) {
                    assert!(w[1].payload_offset >= w[0].payload_offset);
                }
                for (m, s) in messages.iter().zip(&secondary) {
                    assert_eq!(m.channel_id, s.channel_id);
                    assert_eq!(m.log_time_ns, s.log_time_ns);
                }
            }
        }
        // 消息总数守恒：各块之和 = 各轨块之和
        let by_track: u64 = idx
            .tracks
            .iter()
            .flat_map(|t| idx.track_blocks(t))
            .map(|b| b.message_count)
            .sum();
        assert_eq!(messages_total, by_track);
        eprintln!(
            "  {} 轨 / {} 通道 / {} 块 / {} 条消息",
            idx.tracks.len(),
            idx.channels.len(),
            idx.blocks.len(),
            messages_total
        );
    }
}

#[test]
fn corrupted_v1_index_rejected() {
    let Some(dir) = packages().into_iter().next() else {
        eprintln!("跳过：没有可读的 v1 包");
        return;
    };
    let bytes = std::fs::read(dir.join("index.bin")).unwrap();
    for cut in [1usize, 10, 100, 1000, bytes.len() - 1] {
        assert!(Package1Index::decode(&bytes[..cut]).is_err(), "cut {cut}");
    }
    let mut bad = bytes.clone();
    bad[0] = b'X';
    assert!(Package1Index::decode(&bad).is_err());
}
