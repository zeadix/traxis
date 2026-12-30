use prost_reflect::{DescriptorPool, DynamicMessage, MapKey, MessageDescriptor, Value};
use serde_json::{json, Map, Value as Json};
use wasm_bindgen::prelude::*;
use xv_rosmsg::{Decoder, Definition, TypeRegistry, Wire};

const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_VALUES: usize = 262_144;

enum PayloadDecoder {
    Ros(TypeRegistry, String, Wire),
    Protobuf(MessageDescriptor),
}

/// Decode the supplied record payload with its declared schema. This reader
/// belongs to the lazy module and can be released at each recording segment.
#[wasm_bindgen]
pub struct TargetPayloadDecoder(PayloadDecoder);

#[wasm_bindgen]
impl TargetPayloadDecoder {
    #[wasm_bindgen(constructor)]
    pub fn new(encoding: &str, schema: &[u8]) -> Result<Self, JsError> {
        Self::from_schema(encoding, schema).map_err(super::js_err)
    }

    pub fn decode(&self, bytes: &[u8]) -> Result<String, JsError> {
        self.decode_payload(bytes)
            .map(|value| value.to_string())
            .map_err(super::js_err)
    }
}

impl TargetPayloadDecoder {
    fn from_schema(encoding: &str, schema: &[u8]) -> Result<Self, String> {
        let mut fields = schema.splitn(3, |byte| *byte == 0);
        let schema_encoding = fields
            .next()
            .and_then(|value| std::str::from_utf8(value).ok());
        let name = fields
            .next()
            .and_then(|value| std::str::from_utf8(value).ok());
        let (Some(schema_encoding), Some(name), Some(data)) =
            (schema_encoding, name, fields.next())
        else {
            return Err("目标消息缺少定义".into());
        };
        if data.is_empty() || data.len() > MAX_BYTES {
            return Err("目标消息定义超过预算或为空".into());
        }
        if let Some(wire) = xv_rosmsg::wire_of(encoding) {
            let registry = Definition {
                type_name: name,
                encoding: schema_encoding,
                text: data,
            }
            .strict_registry(wire)?;
            return Ok(Self(PayloadDecoder::Ros(registry, name.to_string(), wire)));
        }
        if encoding.eq_ignore_ascii_case("protobuf")
            && schema_encoding.eq_ignore_ascii_case("protobuf")
        {
            let descriptor = DescriptorPool::decode(data)
                .map_err(|error| error.to_string())?
                .get_message_by_name(name.trim_start_matches('.'))
                .ok_or("目标消息定义缺少 Protobuf 类型")?;
            return Ok(Self(PayloadDecoder::Protobuf(descriptor)));
        }
        Err("目标消息定义不支持此编码".into())
    }

    fn decode_payload(&self, bytes: &[u8]) -> Result<Json, String> {
        if bytes.len() > MAX_BYTES {
            return Err("目标消息超过解码预算".into());
        }
        match &self.0 {
            PayloadDecoder::Ros(registry, name, wire) => {
                let mut value = Decoder::new(registry).decode_exact(name, bytes, *wire)?;
                preserve_wide_ids(&mut value);
                Ok(value)
            }
            PayloadDecoder::Protobuf(descriptor) => {
                let message = DynamicMessage::decode(descriptor.clone(), bytes)
                    .map_err(|error| error.to_string())?;
                Projection(MAX_VALUES)
                    .message(&message, 0)
                    .map_err(str::to_owned)
            }
        }
    }
}

fn preserve_wide_ids(value: &mut Json) {
    // Preserve ROS integer identifiers independently of the browser's JSON implementation.
    const JS_MAX: u64 = (1 << 53) - 1;
    match value {
        Json::Number(number)
            if number.as_u64().is_some_and(|value| value > JS_MAX)
                || number
                    .as_i64()
                    .is_some_and(|value| value.unsigned_abs() > JS_MAX) =>
        {
            *value = Json::String(number.to_string());
        }
        Json::Array(values) => values.iter_mut().for_each(preserve_wide_ids),
        Json::Object(values) => values.values_mut().for_each(preserve_wide_ids),
        _ => {}
    }
}

struct Projection(usize);

impl Projection {
    fn message(&mut self, message: &DynamicMessage, depth: usize) -> Result<Json, &'static str> {
        use prost_reflect::ReflectMessage;
        let mut object = Map::new();
        for field in message.descriptor().fields() {
            // Proto3 repeated fields and scalars with implicit presence still
            // have defined empty/default values when omitted from the wire.
            if !message.has_field(&field) && field.supports_presence() {
                continue;
            }
            let value = self.value(message.get_field(&field).as_ref(), depth + 1)?;
            object.insert(field.name().to_owned(), value);
        }
        Ok(Json::Object(object))
    }

    fn value(&mut self, value: &Value, depth: usize) -> Result<Json, &'static str> {
        if depth > 32 || self.0 == 0 {
            return Err("目标消息字段数量或嵌套深度超过预算");
        }
        self.0 -= 1;
        Ok(match value {
            Value::Bool(value) => json!(value),
            Value::I32(value) | Value::EnumNumber(value) => json!(value),
            Value::U32(value) => json!(value),
            Value::I64(value) => Json::String(value.to_string()),
            Value::U64(value) => Json::String(value.to_string()),
            Value::F32(value) => json!(value),
            Value::F64(value) => json!(value),
            Value::String(value) => Json::String(value.clone()),
            Value::Bytes(value) => Json::String(super::b64_encode(value)),
            Value::Message(message) => self.message(message, depth)?,
            Value::List(list) => Json::Array(
                list.iter()
                    .map(|value| self.value(value, depth + 1))
                    .collect::<Result<_, _>>()?,
            ),
            Value::Map(map) => Json::Object(
                map.iter()
                    .map(|(key, value)| {
                        let key = match key {
                            MapKey::Bool(value) => value.to_string(),
                            MapKey::I32(value) => value.to_string(),
                            MapKey::I64(value) => value.to_string(),
                            MapKey::U32(value) => value.to_string(),
                            MapKey::U64(value) => value.to_string(),
                            MapKey::String(value) => value.clone(),
                        };
                        Ok((key, self.value(value, depth + 1)?))
                    })
                    .collect::<Result<_, &'static str>>()?,
            ),
        })
    }
}
