//! 生成单文件 bundle 黄金向量 format/golden/bundle.xvp。
//! 用法：cargo run -p xv-bundle --example gen_golden

use std::path::PathBuf;
use xv_bundle::BundleWriter;
use xv_format::fixtures::golden_package;

fn golden_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../format/golden")
}

fn main() {
    let g = golden_package();
    let mut w = BundleWriter::new();
    // 确定性顺序：index.bin -> dicts -> tracks -> manifest.json（规范 §8）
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
    let bytes = w.finish().unwrap();
    let p = golden_dir().join("bundle.xvp");
    std::fs::write(&p, &bytes).unwrap();
    println!("wrote {} ({} bytes)", p.display(), bytes.len());
}
