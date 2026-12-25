//! xv-query：表达式查询与导出。
//!
//! - `expr`：过滤表达式（比较/逻辑/算术/路径/括号，递归下降解析 + 求值，
//!   缺失路径语义为 false，含模糊测试）；
//! - `walk`：通道消息遍历器（块扫描 + cell 解压，xv-wasm/xv-cli 共用）；
//! - `export`：CSV（RFC 4180 转义）/ JSONL 写入器。

pub mod export;
pub mod expr;
pub mod walk;

pub use export::{csv_field, CsvSeriesWriter, JsonlWriter};
pub use expr::{eval, filter_message, parse, BinOp, Expr, ParseError, Val};
pub use walk::{channel_messages, channel_schema, json_path_value, PackBytes};

pub const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");
