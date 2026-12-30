use super::{Decoder, Reader, Wire};
use crate::{ArraySpec, FieldType, MessageDef, Prim};
use serde_json::{json, Map, Value};

impl Decoder<'_> {
    /// Decode an entire ROS1 or plain CDR message for a data transformation.
    /// Reject unsupported representations and invalid or uncovered bytes.
    pub fn decode_exact(&self, type_name: &str, buf: &[u8], wire: Wire) -> Result<Value, String> {
        let def = self
            .reg
            .get(type_name)
            .ok_or_else(|| format!("未知消息类型：{type_name}"))?;
        let mut r = Reader::new(buf, wire);
        if wire == Wire::Cdr {
            match r.take(4)? {
                [0, endian @ (0 | 1), 0, 0] => {
                    r.le = *endian == 1;
                    r.base = 4;
                }
                _ => return Err("脱敏仅支持无选项的普通 CDR1 封装".into()),
            }
        }
        let mut projection = Exact {
            decoder: self,
            budget: 262_144,
        };
        let result = projection.message(def, &mut r, 0)?;
        if r.remaining() == 0 {
            Ok(result)
        } else {
            Err("ROS 负载有字段定义未覆盖的尾部字节".into())
        }
    }
}

/// Extra validation and resource bounds apply only to exact native
/// transformations. Ordinary playback keeps the same decoding fast path.
struct Exact<'a> {
    decoder: &'a Decoder<'a>,
    budget: usize,
}

impl Exact<'_> {
    fn message(&mut self, def: &MessageDef, r: &mut Reader, depth: usize) -> Result<Value, String> {
        if depth >= 32 {
            return Err("ROS 消息嵌套太深".into());
        }
        let pkg = Decoder::package_of(def);
        let mut result = Map::new();
        for field in &def.fields {
            let count = match field.array {
                ArraySpec::None => 1,
                ArraySpec::Fixed(count) => count,
                ArraySpec::Variable => {
                    r.align(4);
                    r.u32()? as usize
                }
            };
            self.budget = self
                .budget
                .checked_sub(count)
                .ok_or("ROS 消息字段数量超出脱敏预算")?;
            let value = if field.array == ArraySpec::None {
                self.item(&field.ty, pkg, r, depth)?
            } else {
                Value::Array(
                    (0..count)
                        .map(|_| self.item(&field.ty, pkg, r, depth))
                        .collect::<Result<_, _>>()?,
                )
            };
            result.insert(field.name.clone(), value);
        }
        Ok(Value::Object(result))
    }

    fn item(
        &mut self,
        ty: &FieldType,
        pkg: &str,
        r: &mut Reader,
        depth: usize,
    ) -> Result<Value, String> {
        match ty {
            FieldType::Prim(Prim::Bool) => match r.u8()? {
                0 => Ok(Value::Bool(false)),
                1 => Ok(Value::Bool(true)),
                _ => Err("ROS 布尔值无效".into()),
            },
            FieldType::Prim(Prim::String) => {
                r.align(4);
                let size = r.u32()? as usize;
                let bytes = r.bytes(size)?;
                let bytes = if r.wire == Wire::Cdr {
                    bytes.strip_suffix(&[0]).ok_or("CDR 字符串缺少结束符")?
                } else {
                    bytes
                };
                let value = std::str::from_utf8(bytes).map_err(|_| "ROS 字符串不是有效 UTF-8")?;
                Ok(Value::String(value.to_owned()))
            }
            FieldType::Prim(prim @ (Prim::Time | Prim::Duration)) if r.wire == Wire::Ros1 => {
                let seconds = r.u32()?;
                let nanos = r.u32()?;
                Ok(if *prim == Prim::Time {
                    json!({ "sec":seconds, "nanosec":nanos })
                } else {
                    json!({ "sec":seconds as i32, "nanosec":nanos as i32 })
                })
            }
            FieldType::Prim(prim) => self.decoder.read_prim(prim, r),
            FieldType::Nested(name) => {
                let registry = self.decoder.reg;
                let def = if name == "Header" && r.wire == Wire::Ros1 {
                    registry.get("std_msgs/Header")
                } else if name.contains('/') {
                    registry.get(name)
                } else {
                    registry.get(&format!("{pkg}/{name}"))
                }
                .ok_or_else(|| format!("未知嵌套类型：{name}（在 {pkg} 里）"))?;
                self.message(def, r, depth + 1)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TypeRegistry;

    #[test]
    fn exact_cdr_checks_endianness_terminators_and_full_payload() {
        let definition = TypeRegistry::from_sources([(
            "example/Fields".into(),
            "uint16 count\nstring text\n".into(),
        )]);
        let decoder = Decoder::new(&definition);
        let bytes = [0, 0, 0, 0, 0, 7, 12, 34, 0, 0, 0, 2, b'x', 0];
        let result = decoder
            .decode_exact("example/Fields", &bytes, Wire::Cdr)
            .unwrap();
        assert_eq!(result, json!({"count":7,"text":"x"}));
        assert!(decoder
            .decode_exact("example/Fields", &bytes[..13], Wire::Cdr)
            .is_err());
        let mut unterminated = bytes;
        unterminated[13] = b'x';
        assert!(decoder
            .decode_exact("example/Fields", &unterminated, Wire::Cdr)
            .is_err());
        let mut extra = bytes.to_vec();
        extra.push(7);
        assert!(decoder
            .decode_exact("example/Fields", &extra, Wire::Cdr)
            .is_err());
    }

    #[test]
    fn exact_ros1_time_is_unsigned_and_string_bytes_are_preserved() {
        let definition = TypeRegistry::from_sources([(
            "example/Fields".into(),
            "time stamp\nstring text\n".into(),
        )]);
        let decoder = Decoder::new(&definition);
        let bytes = [
            u32::MAX.to_le_bytes().as_slice(),
            &9u32.to_le_bytes(),
            &2u32.to_le_bytes(),
            b"x\0",
        ]
        .concat();
        assert_eq!(
            decoder
                .decode_exact("example/Fields", &bytes, Wire::Ros1)
                .unwrap(),
            json!({"stamp":{"sec":u32::MAX,"nanosec":9},"text":"x\0"})
        );
    }
}
