//! 重新生成格式一致性向量（format/conformance/）与 expect.json。
//! 用法：cargo run -p xv-cli --example gen_conformance
//!
//! 向量变了就是读取器或写入器的行为变了：对照 docs/format-spec.md 的变更记录，
//! 该走 RFC 的先走 RFC（docs/versioning.md），再把生成结果一起提交。

fn main() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../format/conformance");
    let report = xv_cli::conformance::generate(&dir).unwrap_or_else(|e| panic!("{e}"));
    println!("{}", report.summary());
}
