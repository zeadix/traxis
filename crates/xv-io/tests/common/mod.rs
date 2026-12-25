//! 读哪个包：设了 `XV_TEST_PACKAGE` 读那个目录包；否则读仓库里的合成样例
//! `apps/web/public/samples/drive`（带视频轨，公开检出里就有）；都没有就跳过。
#![allow(dead_code)]

use std::path::{Path, PathBuf};

pub fn sample_package() -> Option<PathBuf> {
    let p = match std::env::var_os("XV_TEST_PACKAGE") {
        Some(p) => PathBuf::from(p),
        None => Path::new(env!("CARGO_MANIFEST_DIR")).join("../../apps/web/public/samples/drive"),
    };
    p.join("index.bin").exists().then_some(p)
}
