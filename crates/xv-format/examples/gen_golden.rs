//! 生成规范黄金向量到 format/golden/。
//! 用法：cargo run -p xv-format --example gen_golden
//! 任何输出变化都是规范变更：需同步更新 docs/format-spec.md 变更记录。

use std::path::PathBuf;
use xv_format::fixtures::golden_package;

fn golden_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../format/golden")
}

fn write(path: &str, bytes: &[u8]) {
    let p = golden_dir().join(path);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(&p, bytes).unwrap();
    println!("wrote {} ({} bytes)", p.display(), bytes.len());
}

fn main() {
    let g = golden_package();
    write("index.bin", &g.index_bytes);
    write("block_video.bin", &g.video_block);
    write("block_state.bin", &g.state_block);
    for (name, data) in &g.files {
        write(&format!("pkg/{name}"), data);
    }
    println!(
        "\nvector revision: {}",
        xv_format::fixtures::GOLDEN_VERSION_NOTE
    );
}
