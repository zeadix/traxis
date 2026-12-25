//! K1 选型原型（路线 a）：通用 protobuf wire 扫描 + 最小 .proto 解析器。
//! 与 ROS 路径同构：schema 文本驱动 → 通用解码 → JSON 值。
//! 仅用于体积评估；K2 采纳后正式化（补 packed/map 语义测试与 Foxglove schema 套件）。
//!
//! 目前库里没有调用方（只有本文件自己的测试），所以整个模块放行 dead_code。
#![allow(dead_code)]

/// 最小 .proto 模型：消息 = 字段列表（编号、名、类型）。
#[derive(Clone, Debug)]
pub struct PbMessage {
    pub name: String,
    /// (字段号, 字段名, 类型名, repeated)
    pub fields: Vec<(u32, String, String, bool)>,
}

/// 解析 .proto 文本：只取 message 块与字段行（枚举当 int32 处理；map 当 submessage 处理）。
/// 支持嵌套消息（平铺为 FullName）；跳过 service/option/import/package 行。
pub fn parse_proto(text: &str) -> Vec<PbMessage> {
    let mut out: Vec<PbMessage> = Vec::new();
    let mut stack: Vec<String> = Vec::new();
    // 预处理：{ 与 } 各占一行（单行消息体也成立）
    let text = text.replace('{', " {\n").replace('}', "\n}\n");
    for raw in text.lines() {
        let line = raw.trim();
        if let Some(rest) = line.strip_prefix("message ") {
            let name = rest.trim_end_matches('{').trim().to_string();
            stack.push(name.clone());
            out.push(PbMessage {
                name: stack.join("."),
                fields: Vec::new(),
            });
            continue;
        }
        if line == "}" {
            stack.pop();
            continue;
        }
        let (Some(msg), false) = (out.last_mut(), stack.is_empty()) else {
            continue;
        };
        let line = line.trim_end_matches(';').trim();
        // 字段行：[repeated] TYPE NAME = N
        let toks: Vec<&str> = line.split_whitespace().collect();
        if toks.len() < 4 || toks[toks.len() - 2] != "=" {
            continue;
        }
        let (mut ti, repeated) = if toks[0] == "repeated" {
            (1, true)
        } else {
            (0, false)
        };
        let type_name = toks[ti].to_string();
        ti += 1;
        let name = toks[ti].to_string();
        let number: u32 = toks[toks.len() - 1].parse().unwrap_or(0);
        if number == 0 || name.starts_with("option") || name == "reserved" {
            continue;
        }
        let _ = ti;
        msg.fields.push((number, name, type_name, repeated));
        let _ = repeated;
        void(repeated);
    }
    out
}

fn void<T>(_: T) {}

/// wire 类型：0 varint / 1 i64 / 2 len-delim / 5 i32。
pub(super) fn skip_field(b: &[u8], pos: &mut usize, wt: u8) -> Result<(), String> {
    match wt {
        0 => {
            varint(b, pos)?;
        }
        1 => *pos += 8,
        2 => {
            let len = varint(b, pos)? as usize;
            *pos += len;
        }
        5 => *pos += 4,
        w => return Err(format!("wire type {w} 不支持")),
    }
    if *pos > b.len() {
        return Err("越界".into());
    }
    Ok(())
}

pub(super) fn varint(b: &[u8], pos: &mut usize) -> Result<u64, String> {
    let mut v = 0u64;
    let mut shift = 0;
    loop {
        let byte = *b.get(*pos).ok_or("varint 越界")?;
        *pos += 1;
        v |= ((byte & 0x7f) as u64) << shift;
        if byte & 0x80 == 0 {
            return Ok(v);
        }
        shift += 7;
        if shift > 63 {
            return Err("varint 过长".to_string());
        }
    }
}

/// 用 schema 解码一条 protobuf 消息为 JSON 值（serde_json::Value）。
/// 未在 schema 中的字段按 wire 类型跳过；bytes 字段转 base64（与 ROS 路径一致）。
pub fn decode_message(
    b: &[u8],
    msg_name: &str,
    schema: &[PbMessage],
    out: &mut serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    let msg = schema
        .iter()
        .find(|m| m.name == msg_name)
        .ok_or_else(|| format!("schema 缺消息 {msg_name}"))?;
    let mut pos = 0usize;
    while pos < b.len() {
        let tag = varint(b, &mut pos)?;
        let number = (tag >> 3) as u32;
        let wt = (tag & 7) as u8;
        let field = msg.fields.iter().find(|f| f.0 == number);
        let (fname, ftype, repeated) = match field {
            Some(f) => (f.1.clone(), f.2.clone(), f.3),
            None => {
                skip_field(b, &mut pos, wt)?;
                continue;
            }
        };
        let push_value =
            |v: serde_json::Value, out: &mut serde_json::Map<String, serde_json::Value>| {
                let e = out.entry(fname.clone());
                match e {
                    serde_json::map::Entry::Occupied(mut o) => {
                        if !o.get().is_array() {
                            let old = o.get().clone();
                            o.insert(serde_json::Value::Array(vec![old, v]));
                        } else {
                            o.get_mut().as_array_mut().unwrap().push(v);
                        }
                    }
                    serde_json::map::Entry::Vacant(vac) => {
                        // packed 数值数组本身就是数组：直接插入（不二次包裹）
                        vac.insert(if repeated && !v.is_array() {
                            serde_json::Value::Array(vec![v])
                        } else {
                            v
                        });
                    }
                }
            };
        match wt {
            0 => {
                let v = varint(b, &mut pos)?;
                let val = match ftype.as_str() {
                    "bool" => serde_json::Value::Bool(v != 0),
                    "int64" | "sint64" | "uint64" | "fixed64" | "sfixed64" => {
                        serde_json::Value::Number(v.into())
                    }
                    // int32/sint32/uint32 等：按有符号简化（枚举值/计数场景足够；选型结论里注明）
                    _ => serde_json::Value::Number((v as i64).into()),
                };
                push_value(val, out);
            }
            2 => {
                let len = varint(b, &mut pos)? as usize;
                let end = pos + len;
                if end > b.len() {
                    return Err("len-delim 越界".into());
                }
                let slice = &b[pos..end];
                pos = end;
                let val = if ftype == "string" {
                    serde_json::Value::String(String::from_utf8_lossy(slice).into_owned())
                } else if ftype == "bytes" {
                    serde_json::Value::String(base64_encode(slice))
                } else if schema.iter().any(|m| m.name == ftype) || ftype.contains('.') {
                    // 子消息：递归
                    let mut sub = serde_json::Map::new();
                    decode_message(slice, &ftype.clone(), schema, &mut sub)?;
                    serde_json::Value::Object(sub)
                } else if ftype == "float"
                    || ftype == "double"
                    || ftype == "fixed32"
                    || ftype == "sfixed32"
                {
                    // packed 数值数组（len-delim 装的数值）：本身就是数组，直接插入不再包裹
                    let mut arr = Vec::new();
                    let mut pp = 0usize;
                    while pp < slice.len() {
                        match ftype.as_str() {
                            "float" => {
                                arr.push(serde_json::Value::from(f32::from_le_bytes(
                                    slice[pp..pp + 4].try_into().unwrap(),
                                )));
                                pp += 4;
                            }
                            "double" => {
                                arr.push(serde_json::Value::from(f64::from_le_bytes(
                                    slice[pp..pp + 8].try_into().unwrap(),
                                )));
                                pp += 8;
                            }
                            "fixed32" | "sfixed32" => {
                                arr.push(serde_json::Value::Number(
                                    u32::from_le_bytes(slice[pp..pp + 4].try_into().unwrap())
                                        .into(),
                                ));
                                pp += 4;
                            }
                            _ => {
                                arr.push(serde_json::Value::Number(
                                    varint(slice, &mut pp).unwrap_or(0).into(),
                                ));
                            }
                        }
                    }
                    serde_json::Value::Array(arr)
                } else {
                    // 未知 len-delim：base64 保留原始字节
                    serde_json::Value::String(base64_encode(slice))
                };
                push_value(val, out);
            }
            5 => {
                let v = u32::from_le_bytes(b[pos..pos + 4].try_into().unwrap());
                pos += 4;
                let val = if ftype == "float" {
                    serde_json::Value::from(f32::from_bits(v))
                } else {
                    serde_json::Value::Number(v.into())
                };
                push_value(val, out);
            }
            1 => {
                let v = u64::from_le_bytes(b[pos..pos + 8].try_into().unwrap());
                pos += 8;
                let val = if ftype == "double" {
                    serde_json::Value::from(f64::from_bits(v))
                } else {
                    serde_json::Value::Number(v.into())
                };
                push_value(val, out);
            }
            w => return Err(format!("wire type {w} 不支持")),
        }
    }
    Ok(())
}

/// 精简 base64（alphabet + padding；仅评估用，正式化时复用既有实现）。
fn base64_encode(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let b = [c[0], *c.get(1).unwrap_or(&0), *c.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if c.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// K1 评估入口：schema 文本 + 消息名 + 字节 → JSON 字符串。
#[allow(clippy::type_complexity)]
pub fn pb_decode_eval(proto_text: &str, msg_name: &str, data: &[u8]) -> Result<String, String> {
    let schema = parse_proto(proto_text);
    let mut out = serde_json::Map::new();
    decode_message(data, msg_name, &schema, &mut out)?;
    Ok(serde_json::Value::Object(out).to_string())
}

#[cfg(test)]
mod pb_tests {
    use super::*;

    /// Foxglove SceneUpdate 风格：嵌套子消息 + repeated + 枚举值 + 字符串
    // 标准 .proto 格式（每条语句一行）——与 Foxglove 发布的 schema 一致
    const SCHEMA: &str = r#"
    message Pose {
      double x = 1;
      double y = 2;
    }
    message SceneEntity {
      uint32 id = 1;
      Pose pose = 2;
      repeated float coords = 3;
      string frame = 4;
    }
    message SceneUpdate {
      string frame_id = 1;
      repeated SceneEntity entities = 2;
    }
    "#;

    fn varint_push(out: &mut Vec<u8>, mut v: u64) {
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
    }

    #[test]
    fn decodes_nested_repeated_and_packed() {
        // SceneEntity: id=1 (42), pose=2 {x=1.5, y=2.5}, coords=3 packed [1.0, 2.0], frame=4 "map"
        let mut entity = Vec::new();
        entity.push(0x08);
        varint_push(&mut entity, 42);
        entity.push(0x12);
        let mut pose = Vec::new();
        pose.push(0x09);
        pose.extend_from_slice(&1.5f64.to_le_bytes());
        pose.push(0x11);
        pose.extend_from_slice(&2.5f64.to_le_bytes());
        varint_push(&mut entity, pose.len() as u64);
        entity.extend_from_slice(&pose);
        entity.push(0x1a);
        let mut coords = Vec::new();
        coords.extend_from_slice(&1.0f32.to_le_bytes());
        coords.extend_from_slice(&2.0f32.to_le_bytes());
        varint_push(&mut entity, coords.len() as u64);
        entity.extend_from_slice(&coords);
        entity.push(0x22);
        varint_push(&mut entity, 3);
        entity.extend_from_slice(b"map");

        let mut msg = Vec::new();
        msg.push(0x0a);
        varint_push(&mut msg, 4);
        msg.extend_from_slice(b"odom");
        msg.push(0x12);
        varint_push(&mut msg, entity.len() as u64);
        msg.extend_from_slice(&entity);

        let json = pb_decode_eval(SCHEMA, "SceneUpdate", &msg).unwrap();
        assert!(json.contains(r#""frame_id":"odom""#), "{}", json);
        assert!(json.contains(r#""id":42"#), "{}", json);
        assert!(
            json.contains(r#""x":1.5"#) && json.contains(r#""y":2.5"#),
            "{}",
            json
        );
        assert!(json.contains(r#""frame":"map""#), "{}", json);
        // coords 是 packed float 数组
        assert!(json.contains(r#""coords":[1"#), "{}", json);
    }

    #[test]
    fn unknown_fields_are_skipped() {
        // schema 只认识 field 1；消息里带 field 9（varint）与 field 10（len-delim）
        const S: &str = "message M {\n  uint32 a = 1;\n}";
        let mut msg = Vec::new();
        msg.push(0x08);
        varint_push(&mut msg, 7);
        msg.push(0x48);
        varint_push(&mut msg, 123);
        msg.push(0x52);
        varint_push(&mut msg, 3);
        msg.extend_from_slice(b"abc");
        let json = pb_decode_eval(S, "M", &msg).unwrap();
        assert!(json.contains(r#""a":7"#), "{}", json);
        assert!(!json.contains("abc"), "{}", json);
    }

    #[test]
    fn repeated_varints_become_arrays() {
        const S: &str = "message M {\n  repeated uint32 v = 1;\n}";
        let mut msg = Vec::new();
        msg.push(0x08);
        varint_push(&mut msg, 1);
        msg.push(0x08);
        varint_push(&mut msg, 2);
        let json = pb_decode_eval(S, "M", &msg).unwrap();
        assert!(json.contains(r#""v":[1,2]"#), "{}", json);
    }
}
