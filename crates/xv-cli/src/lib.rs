//! xv-cli 的库部分：包校验（validate）与格式一致性向量（conformance）。
//!
//! 可执行文件 `xvdata` 在 main.rs；库单独拎出来是为了让示例（生成向量的 gen_conformance）
//! 与测试能调用同一份实现。

pub mod conformance;
pub mod package;
pub mod validate;
