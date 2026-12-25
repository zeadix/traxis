//! 开发用「目录包封成单文件」：把一个已发布好的目录包封成 .xvp 单文件包（ZIP/store），
//! 内容逐字节不变——同一份数据的两种外壳，正好用来对照验证 Web 端对两种包的取数。
//!
//! ```text
//! cargo run -p xv-convert --example dir_to_bundle -- <包目录> <输出 .xvp>
//! ```
//!
//! 正式产出单文件包请用 `xvdata convert ... --format bundle`（从 mcap/bag 一步转换）。
use std::path::PathBuf;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() != 2 {
        eprintln!("用法：cargo run -p xv-convert --example dir_to_bundle -- <包目录> <输出 .xvp>");
        std::process::exit(2);
    }
    let src = PathBuf::from(&args[0]);
    let out = PathBuf::from(&args[1]);
    xv_convert::write_bundle(&src, &out).unwrap_or_else(|e| panic!("封包失败：{e}"));
    // 自检：按远程打开的口径——只看文件末尾 64KiB——解析中央目录，
    // 条目数 = 索引 + 各 pack + 清单 + 包目录里的 sidecar
    let bytes = std::fs::read(&out).expect("读回输出文件");
    let tail = &bytes[bytes.len().saturating_sub(65_536)..];
    let entries = xv_bundle::parse_central_dir_tail(tail).expect("解析中央目录失败");
    let index = xv_format::PackageIndex::decode(
        &std::fs::read(src.join("index.bin")).expect("读 index.bin"),
    )
    .expect("索引解码失败");
    let sidecars = xv_bundle::SIDECARS
        .iter()
        .filter(|n| src.join(n).is_file())
        .count();
    assert_eq!(
        entries.len(),
        1 + index.file_paths.len() + 1 + sidecars,
        "条目数不对"
    );
    println!(
        "封包完成：{} 个条目，{:.1} MB -> {}",
        entries.len(),
        bytes.len() as f64 / 1e6,
        out.display()
    );
}
