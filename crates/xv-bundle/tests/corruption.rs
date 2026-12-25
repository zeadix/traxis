//! bundle 容器模糊测试：任意字节输入下解析只允许 Ok/Err，绝不 panic。

use xv_bundle::{parse_central_dir, parse_central_dir_tail, BundleReader};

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

fn sample_bundle() -> Vec<u8> {
    let mut w = xv_bundle::BundleWriter::new();
    w.add(
        "index.bin",
        &(0u32..64)
            .flat_map(|v| v.to_le_bytes())
            .collect::<Vec<u8>>(),
    )
    .unwrap();
    w.add("tracks/track-000-pack-00000.bin", &[0xAB; 128])
        .unwrap();
    w.add("manifest.json", br#"{"format_version":2}"#).unwrap();
    w.finish().unwrap()
}

#[test]
fn fuzz_bundle_bit_flips() {
    let base = sample_bundle();
    let mut rng = Rng(0x1234_5678_9ABC_DEF0);
    for _ in 0..3000 {
        let mut bytes = base.clone();
        let flips = 1 + rng.below(10);
        for _ in 0..flips {
            let i = rng.below(bytes.len());
            bytes[i] = rng.next() as u8;
        }
        let _ = BundleReader::parse(&bytes);
        let _ = parse_central_dir(&bytes);
    }
}

#[test]
fn fuzz_bundle_truncations() {
    let base = sample_bundle();
    let mut cut = 0usize;
    while cut < base.len() {
        assert!(BundleReader::parse(&base[..cut]).is_err());
        cut += 1 + cut / 32;
    }
}

#[test]
fn fuzz_bundle_tail_flips() {
    // 远程打开的口径：只拿文件尾部的一段，目录区被翻转、切片起点任意
    let mut w = xv_bundle::BundleWriter::new();
    w.add("index.bin", &vec![7u8; 300 * 1024]).unwrap();
    w.add("tracks/track-000-pack-00000.bin", &[0xAB; 128])
        .unwrap();
    w.add("manifest.json", br#"{"format_version":2}"#).unwrap();
    let base = w.finish().unwrap();
    let mut rng = Rng(0x0F1E_2D3C_4B5A_6978);
    for _ in 0..3000 {
        let mut bytes = base.clone();
        let flips = 1 + rng.below(10);
        for _ in 0..flips {
            let i = bytes.len() - 600 + rng.below(600);
            bytes[i] = rng.next() as u8;
        }
        let tail = &bytes[bytes.len() - 1 - rng.below(2048)..];
        let _ = parse_central_dir_tail(tail);
    }
}
