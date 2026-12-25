//! 损坏注入与模糊测试：任意字节输入下所有解码入口只允许 Ok/Err，绝不 panic、
//! 不触发巨量分配（计数容量上限的验证）。使用确定性 PRNG，失败可复现。

use xv_format::fixtures::golden_package;
use xv_format::*;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

fn all_decode_apis(bytes: &[u8]) {
    let _ = PackageIndex::decode(bytes);
    let _ = BlockHeader::decode(bytes);
    let _ = decode_cell_table(bytes, 0);
    let _ = decode_secondary(bytes, 0);
    let _ = decode_messages(bytes);
    let _ = validate_pack(bytes);
    let mut pos = 0usize;
    while pos < bytes.len() {
        let _ = decode_message(bytes, &mut pos);
        pos += 1;
    }
}

#[test]
fn fuzz_index_and_blocks_bit_flips() {
    let g = golden_package();
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    for round in 0..3000 {
        let base = match round % 3 {
            0 => &g.index_bytes,
            1 => &g.state_block,
            _ => &g.video_block,
        };
        let mut bytes = base.clone();
        let flips = 1 + rng.below(8);
        for _ in 0..flips {
            let i = rng.below(bytes.len());
            bytes[i] = rng.next() as u8;
        }
        all_decode_apis(&bytes);
    }
}

#[test]
fn fuzz_truncations() {
    let g = golden_package();
    for base in [&g.index_bytes, &g.state_block, &g.video_block] {
        let mut cut = 0usize;
        while cut < base.len() {
            all_decode_apis(&base[..cut]);
            cut += 1 + cut / 64 + 1; // 覆盖稀疏与密集两种截断粒度
        }
        all_decode_apis(base); // 完整输入基线
    }
}

#[test]
fn fuzz_header_count_fields() {
    // 定向篡改头部计数字段（u32 LE）：track/block/channel/schema 计数在偏移 36..52
    let g = golden_package();
    let mut bytes = g.index_bytes.clone();
    for offset in [36usize, 40, 44, 48, 52, 60, 68] {
        for v in [0xFFFF_FFFFu64, 0x7FFF_FFFF, 0x0100_0000, 1, 0] {
            bytes[offset..offset + 4].copy_from_slice(&(v as u32).to_le_bytes());
            // 只要求不 panic / 不 OOM
            let _ = PackageIndex::decode(&bytes);
        }
    }
}

#[test]
fn fuzz_block_length_field() {
    // 篡改块头的长度字段
    let g = golden_package();
    let mut bytes = g.video_block.clone();
    for offset in [40usize, 48, 56, 64, 72, 80] {
        for v in [0xFFFF_FFFFu64, 0x0100_0000, 0] {
            bytes[offset..offset + 8].copy_from_slice(&v.to_le_bytes());
            let _ = BlockHeader::decode(&bytes);
        }
    }
}
