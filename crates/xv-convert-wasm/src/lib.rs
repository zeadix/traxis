//! F3：MCAP/bag → XVP 转换（wasm 懒加载模块）。
//! 主模块（xv-wasm）保持首屏预算；本模块仅在用户拖入 .mcap/.bag 时按需加载。

use wasm_bindgen::prelude::*;

mod target_payload;

fn js_err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&format!("{e}"))
}

/// MCAP 字节 → XVP 虚拟目录（JSON：{files:[{name,base64}], messageCount, blockCount}）。
#[wasm_bindgen]
pub fn convert_mcap(mcap: Vec<u8>) -> Result<String, JsError> {
    let opts = xv_convert::ConvertOptions::default();
    let (shell, stats) = xv_convert::convert_mcap_bytes_to_shell(&mcap, &opts).map_err(js_err)?;
    let files: Vec<String> = shell
        .files
        .iter()
        .map(|(name, data)| {
            format!(
                r#"{{"name":{},"base64":{}}}"#,
                json_str(name),
                json_str(&b64_encode(data))
            )
        })
        .collect();
    Ok(format!(
        r#"{{"files":[{}],"messageCount":{},"blockCount":{}}}"#,
        files.join(","),
        stats.message_count,
        stats.block_count
    ))
}

/// ROS1 bag 字节 → MCAP 字节（规范化；db3 需 sqlite 仅原生）。
#[wasm_bindgen]
pub fn normalize_bag(bag: Vec<u8>) -> Result<Vec<u8>, JsError> {
    let (out, _stats) = xv_convert::rosimport::to_mcap_bytes_from_bytes(
        bag,
        xv_convert::rosimport::RosSourceKind::Bag,
    )
    .map_err(js_err)?;
    Ok(out)
}

fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn b64_encode(data: &[u8]) -> String {
    const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(TBL[(n >> 18) as usize & 63] as char);
        out.push(TBL[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TBL[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TBL[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// Binary transfer for remote windows. Move each file out once without constructing
/// a base64 string or a second copy of the entire package in JS.
#[wasm_bindgen]
pub struct ConvertedWindow {
    files: Vec<(String, Vec<u8>)>,
}

#[wasm_bindgen]
impl ConvertedWindow {
    #[wasm_bindgen(constructor)]
    pub fn new(mcap: Vec<u8>) -> Result<ConvertedWindow, JsError> {
        let (shell, _) =
            xv_convert::convert_mcap_bytes_to_shell(&mcap, &xv_convert::ConvertOptions::default())
                .map_err(js_err)?;
        Ok(Self { files: shell.files })
    }

    pub fn next_name(&self) -> Option<String> {
        self.files.last().map(|(name, _)| name.clone())
    }

    pub fn take_file(&mut self) -> Option<Vec<u8>> {
        self.files.pop().map(|(_, data)| data)
    }
}

/// Decode a bounded lookback chunk in the conversion worker. Reuse the
/// normal MCAP CRC, decompressed size and compression checks.
#[wasm_bindgen]
pub fn mcap_chunk_records(payload: &[u8]) -> Result<Vec<u8>, JsError> {
    xv_mcap::parse_chunk(payload).map_err(js_err)
}
