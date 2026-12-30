//! Decode schema-backed binary messages before applying the MCAP field allowlist.
//! This module never copies the source binary body, schema or unknown tags into
//! the projected output.
use base64::{engine::general_purpose::STANDARD, Engine};
use prost_reflect::{DescriptorPool, DynamicMessage, MapKey, MessageDescriptor, Value};
use serde_json::{json, Map, Value as Json};
use xv_format::SchemaRecord;
use xv_rosmsg::{Decoder, Definition, IdlDecoder, TypeRegistry, Wire};

const MAX_SCHEMA_BYTES: usize = 4 * 1024 * 1024;
const MAX_MESSAGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_VALUES: usize = 262_144;

pub enum BinaryDecoder {
    Ros {
        type_name: String,
        registry: TypeRegistry,
        wire: Wire,
        cdr2: Option<Result<IdlDecoder, String>>,
    },
    RosIdl(IdlDecoder),
    Protobuf(MessageDescriptor),
}

impl BinaryDecoder {
    pub fn new(encoding: &str, schema: &SchemaRecord) -> Result<Self, String> {
        if schema.data.is_empty() || schema.data.len() > MAX_SCHEMA_BYTES {
            return Err("二进制脱敏需要非空且不超过 4 MiB 的消息定义".into());
        }
        if let Some(wire) = xv_rosmsg::wire_of(encoding) {
            if wire == Wire::Cdr && schema.encoding.eq_ignore_ascii_case("ros2idl") {
                return IdlDecoder::new(&schema.name, &schema.data).map(Self::RosIdl);
            }
            let registry = Definition {
                type_name: &schema.name,
                encoding: &schema.encoding,
                text: &schema.data,
            }
            .strict_registry(wire)?;
            let cdr2 =
                (wire == Wire::Cdr).then(|| IdlDecoder::from_ros2_msg(&schema.name, &registry));
            return Ok(Self::Ros {
                type_name: schema.name.clone(),
                registry,
                wire,
                cdr2,
            });
        }
        if encoding.eq_ignore_ascii_case("protobuf")
            && schema.encoding.eq_ignore_ascii_case("protobuf")
        {
            let pool = DescriptorPool::decode(schema.data.as_slice())
                .map_err(|_| "Protobuf 消息定义必须是有效的 FileDescriptorSet")?;
            let message = pool
                .get_message_by_name(schema.name.trim_start_matches('.'))
                .ok_or("Protobuf 消息定义中找不到 schema 名称")?;
            return Ok(Self::Protobuf(message));
        }
        Err("该消息编码或 schema 不支持字段脱敏".into())
    }

    pub fn decode(&self, bytes: &[u8]) -> Result<Vec<u8>, String> {
        if bytes.len() > MAX_MESSAGE_BYTES {
            return Err("二进制消息超过 4 MiB 脱敏上限".into());
        }
        let json = match self {
            Self::Ros {
                type_name,
                registry,
                wire,
                cdr2,
            } => match cdr2 {
                Some(decoder) if IdlDecoder::is_cdr2(bytes) => {
                    decoder.as_ref().map_err(String::as_str)?.decode(bytes)?
                }
                _ => Decoder::new(registry).decode_exact(type_name, bytes, *wire)?,
            },
            Self::RosIdl(decoder) => decoder.decode(bytes)?,
            Self::Protobuf(descriptor) => {
                let decoded = DynamicMessage::decode(descriptor.clone(), bytes)
                    .map_err(|_| "Protobuf 消息无法按声明的 schema 解码")?;
                let mut remaining = MAX_VALUES;
                projected_message(&decoded, 0, &mut remaining)?
            }
        };
        serde_json::to_vec(&json).map_err(|_| "无法将二进制消息转换为 JSON".into())
    }
}

fn projected_message(
    input: &DynamicMessage,
    depth: usize,
    remaining: &mut usize,
) -> Result<Json, &'static str> {
    let mut mapped = Map::new();
    // fields() exposes only declared fields that are present in the decoded
    // message. Unknown fields, extensions and schema defaults are excluded.
    for (field, raw) in input.fields() {
        mapped.insert(
            field.name().to_owned(),
            projected_value(raw, depth + 1, remaining)?,
        );
    }
    Ok(Json::Object(mapped))
}

fn projected_value(
    value: &Value,
    depth: usize,
    remaining: &mut usize,
) -> Result<Json, &'static str> {
    if depth > 32 || *remaining == 0 {
        return Err("Protobuf 消息深度或字段数量超出脱敏预算");
    }
    *remaining -= 1;
    Ok(match value {
        Value::Bool(v) => Json::Bool(*v),
        Value::I32(v) | Value::EnumNumber(v) => json!(v),
        Value::I64(v) => json!(v),
        Value::U32(v) => json!(v),
        Value::U64(v) => json!(v),
        Value::F32(v) => float(f64::from(*v)),
        Value::F64(v) => float(*v),
        Value::String(v) => Json::String(v.clone()),
        Value::Bytes(v) => Json::String(STANDARD.encode(v)),
        Value::Message(v) => projected_message(v, depth, remaining)?,
        Value::List(v) => Json::Array(
            v.iter()
                .map(|value| projected_value(value, depth + 1, remaining))
                .collect::<Result<_, _>>()?,
        ),
        Value::Map(entries) => Json::Object(
            entries
                .iter()
                .map(|(key, value)| {
                    let name = match key {
                        MapKey::Bool(v) => v.to_string(),
                        MapKey::I32(v) => v.to_string(),
                        MapKey::I64(v) => v.to_string(),
                        MapKey::U32(v) => v.to_string(),
                        MapKey::U64(v) => v.to_string(),
                        MapKey::String(v) => v.clone(),
                    };
                    Ok((name, projected_value(value, depth + 1, remaining)?))
                })
                .collect::<Result<_, &'static str>>()?,
        ),
    })
}

fn float(value: f64) -> Json {
    if value.is_finite() {
        json!(value)
    } else {
        Json::String(
            if value.is_nan() {
                "nan"
            } else if value.is_sign_negative() {
                "-inf"
            } else {
                "inf"
            }
            .to_owned(),
        )
    }
}
