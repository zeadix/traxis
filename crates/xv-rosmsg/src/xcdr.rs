//! Native exact XCDR projection. Wire layouts follow DDS-XTypes 1.3 §7.4.
use std::collections::{HashMap, HashSet};

use serde_json::{json, Map, Value};

use crate::{
    idl::{Extensibility, IdlDecoder, Member, Structure, Type},
    ArraySpec, FieldType, Prim, TypeRegistry,
};

const MAX_DEPTH: usize = 32;
const MAX_VALUES: usize = 262_144;
const CDR1_EXTENDED: u16 = 0x3f01;
const CDR1_LIST_END: u16 = 0x3f02;
const CDR1_IGNORE: u16 = 0x3f03;
const MEMBER_ID_MASK: u32 = 0x0fff_ffff;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Version {
    Cdr1,
    Cdr2,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Encoding {
    version: Version,
    layout: Extensibility,
    little_endian: bool,
}

impl Encoding {
    fn from_header(payload: &[u8]) -> Result<Self, &'static str> {
        use Extensibility::{Appendable, Final, Mutable};
        use Version::{Cdr1, Cdr2};
        let &[0, kind, 0, 0..=3, ..] = payload else {
            return Err("CDR 封装头或选项无效");
        };
        // RTPS serialization identifiers and the corresponding XTypes ENC_HEADER values.
        let (version, layout) = match kind & !1 {
            0x00 => (Cdr1, Final),
            0x02 => (Cdr1, Mutable),
            0x06 | 0x10 => (Cdr2, Final),
            0x08 | 0x14 => (Cdr2, Appendable),
            0x0a | 0x12 => (Cdr2, Mutable),
            _ => return Err("CDR 封装类型不受支持"),
        };
        Ok(Self {
            version,
            layout,
            little_endian: kind & 1 != 0,
        })
    }
}

impl IdlDecoder {
    /// Adapt an already-validated ROS 2 .msg layout for plain CDR2.
    pub fn from_ros2_msg(type_name: &str, registry: &TypeRegistry) -> Result<Self, String> {
        let mut definitions = HashMap::new();
        let mut active = HashSet::new();
        let root = msg_structure(type_name, registry, &mut definitions, &mut active, 0)?;
        Ok(Self {
            root,
            definitions,
            aliases: HashMap::new(),
        })
    }

    pub fn is_cdr2(payload: &[u8]) -> bool {
        matches!(payload, [0, 0x06..=0x0b | 0x10..=0x15, ..])
    }

    /// Decode every recognized value and require exact consumption of all bounded
    /// regions. A projection never synthesizes defaults for absent members.
    pub fn decode(&self, payload: &[u8]) -> Result<Value, String> {
        let encoding = Encoding::from_header(payload)?;
        let structure = self
            .definitions
            .get(&self.root)
            .ok_or("ROS CDR 根类型不存在")?;
        use Extensibility::{Appendable, Final};
        // DDS-XTypes defaults unspecified aggregates to appendable. DDS
        // compilers may override that default. For an unspecified top-level
        // type, the positional CDR2 encapsulation declares which default was
        // used. Parameter lists always require an explicitly mutable schema.
        let default_layout = match (structure.layout, encoding.version, encoding.layout) {
            (None, Version::Cdr2, Final) => Final,
            _ => Appendable,
        };
        let layout = match (encoding.version, structure.layout.unwrap_or(default_layout)) {
            (Version::Cdr1, Appendable) => Final,
            (_, declared) => declared,
        };
        if layout != encoding.layout {
            return Err("ROS CDR 封装与 schema 的可扩展性不匹配".into());
        }
        let padding = payload[3] as usize;
        let end = match (padding, payload.len() % 4) {
            (0, _) => payload.len(),
            (_, 0) => payload.len() - padding,
            (padding, remainder) if padding + remainder == 4 => payload.len(),
            _ => return Err("ROS CDR 封装的尾部填充长度无效".into()),
        };
        let bytes = payload.get(4..end).ok_or("ROS CDR 缺少消息正文")?;
        let mut reader = Reader {
            bytes,
            pos: 0,
            origin: 0,
            endian: encoding.little_endian,
            version: encoding.version,
        };
        let mut state = Projection {
            schema: self,
            default_layout,
            budget: MAX_VALUES,
        };
        let decoded = state.structure(structure, &mut reader, 0)?;
        reader.done()?;
        Ok(decoded)
    }
}

fn msg_structure(
    name: &str,
    registry: &TypeRegistry,
    definitions: &mut HashMap<String, Structure>,
    active: &mut HashSet<String>,
    depth: usize,
) -> Result<String, String> {
    let structure = registry
        .get(name)
        .ok_or_else(|| format!("未知 ROS CDR2 消息类型：{name}"))?;
    let name = structure.name.clone();
    if definitions.contains_key(&name) {
        return Ok(name);
    }
    if depth >= MAX_DEPTH || !active.insert(name.clone()) {
        return Err("ROS CDR2 .msg 定义递归或嵌套太深".into());
    }
    let package = name.split('/').next().ok_or("ROS CDR2 .msg 类型缺少包名")?;
    let mut fields = Vec::new();
    for (index, field) in structure.fields.iter().enumerate() {
        let ty = match &field.ty {
            FieldType::Prim(Prim::String) => Type::String(None),
            FieldType::Prim(Prim::Time | Prim::Duration) => {
                let builtin = "builtin_interfaces::TimeOrDuration";
                definitions
                    .entry(builtin.to_owned())
                    .or_insert_with(|| Structure {
                        layout: Some(Extensibility::Final),
                        by_id: HashMap::new(),
                        fields: vec![
                            Member {
                                name: "sec".into(),
                                id: 0,
                                optional: false,
                                ty: Type::Scalar(Prim::Int32),
                            },
                            Member {
                                name: "nanosec".into(),
                                id: 1,
                                optional: false,
                                ty: Type::Scalar(Prim::Uint32),
                            },
                        ],
                    });
                Type::Structure(builtin.to_owned())
            }
            FieldType::Prim(primitive) => Type::Scalar(primitive.clone()),
            FieldType::Nested(nested) => {
                let full = if nested.contains('/') {
                    nested.clone()
                } else {
                    format!("{package}/{nested}")
                };
                Type::Structure(msg_structure(
                    &full,
                    registry,
                    definitions,
                    active,
                    depth + 1,
                )?)
            }
        };
        let ty = match field.array {
            ArraySpec::None => ty,
            ArraySpec::Fixed(size) => Type::Array(Box::new(ty), vec![size]),
            ArraySpec::Variable => Type::Sequence(Box::new(ty), None),
        };
        fields.push(Member {
            name: field.name.clone(),
            id: index as u32,
            optional: false,
            ty,
        });
    }
    active.remove(&name);
    definitions.insert(
        name.clone(),
        Structure {
            layout: Some(Extensibility::Final),
            fields,
            by_id: HashMap::new(),
        },
    );
    Ok(name)
}

struct Projection<'a> {
    schema: &'a IdlDecoder,
    default_layout: Extensibility,
    budget: usize,
}

impl Projection<'_> {
    fn spend(&mut self, count: usize) -> Result<(), &'static str> {
        self.budget = self
            .budget
            .checked_sub(count)
            .ok_or("ROS CDR 字段超出脱敏预算")?;
        Ok(())
    }

    fn structure(
        &mut self,
        schema: &Structure,
        reader: &mut Reader<'_>,
        depth: usize,
    ) -> Result<Value, String> {
        let mut object = Map::new();
        match (reader.version, schema.layout.unwrap_or(self.default_layout)) {
            (Version::Cdr1, Extensibility::Mutable) => {
                object = self.mutable(schema, reader, depth)?;
            }
            (Version::Cdr2, Extensibility::Mutable) => {
                let mut body = reader.delimiter()?;
                object = self.mutable(schema, &mut body, depth)?;
                body.done()?;
            }
            (Version::Cdr2, Extensibility::Appendable) => {
                let mut body = reader.delimiter()?;
                self.positional(schema, &mut body, depth, &mut object)?;
                body.done()?;
            }
            _ => self.positional(schema, reader, depth, &mut object)?,
        }
        Ok(Value::Object(object))
    }

    fn positional(
        &mut self,
        schema: &Structure,
        reader: &mut Reader<'_>,
        depth: usize,
        object: &mut Map<String, Value>,
    ) -> Result<(), String> {
        for field in &schema.fields {
            let value = if field.optional {
                match reader.version {
                    Version::Cdr1 => {
                        let Header::Member { id, size, .. } = reader.parameter()? else {
                            return Err("ROS CDR 可选字段缺少参数头".into());
                        };
                        if id != field.id {
                            return Err("ROS CDR 可选字段的成员 ID 与 schema 不符".into());
                        }
                        if size == 0 {
                            continue;
                        }
                        let mut member = reader.region(size, true)?;
                        let value = self.value(&field.ty, &mut member, depth + 1)?;
                        member.done()?;
                        value
                    }
                    Version::Cdr2 => {
                        if !reader.boolean()? {
                            continue;
                        }
                        self.value(&field.ty, reader, depth + 1)?
                    }
                }
            } else {
                self.value(&field.ty, reader, depth + 1)?
            };
            object.insert(field.name.clone(), value);
        }
        Ok(())
    }

    fn mutable(
        &mut self,
        schema: &Structure,
        reader: &mut Reader<'_>,
        depth: usize,
    ) -> Result<Map<String, Value>, String> {
        let mut object = Map::new();
        let mut seen = HashSet::new();
        while reader.version == Version::Cdr1 || !reader.is_empty() {
            self.spend(1)?;
            let header = match reader.version {
                Version::Cdr1 => reader.parameter()?,
                Version::Cdr2 => reader.enhanced_member()?,
            };
            let (id, size, must_understand) = match header {
                Header::End => break,
                Header::Ignore(size) => {
                    reader.take(size)?;
                    continue;
                }
                Header::Member {
                    id,
                    size,
                    must_understand,
                } => (id, size, must_understand),
            };
            if !seen.insert(id) {
                return Err("ROS CDR 参数列表有重复成员 ID".into());
            }
            let mut member = reader.region(size, reader.version == Version::Cdr1)?;
            if let Some(&index) = schema.by_id.get(&id) {
                let field = &schema.fields[index];
                let value = self.value(&field.ty, &mut member, depth + 1)?;
                member.done()?;
                object.insert(field.name.clone(), value);
            } else if must_understand {
                return Err("ROS CDR 参数列表有 schema 未声明的必识别成员".into());
            }
        }
        Ok(object)
    }

    fn resolve_alias<'a>(
        schema: &'a IdlDecoder,
        mut ty: &'a Type,
    ) -> Result<&'a Type, &'static str> {
        for _ in 0..MAX_DEPTH {
            let Type::Structure(name) = ty else {
                return Ok(ty);
            };
            let Some(alias) = schema.aliases.get(name) else {
                return Ok(ty);
            };
            ty = alias;
        }
        Err("ROS IDL 类型别名循环或嵌套太深")
    }

    fn value(&mut self, ty: &Type, reader: &mut Reader<'_>, depth: usize) -> Result<Value, String> {
        if depth > MAX_DEPTH {
            return Err("ROS CDR 消息嵌套超出脱敏预算".into());
        }
        self.spend(1)?;
        match Self::resolve_alias(self.schema, ty)? {
            Type::Scalar(primitive) => reader.scalar(primitive).map_err(Into::into),
            Type::String(bound) => {
                let count = reader.u32()? as usize;
                let bytes = reader
                    .take(count)?
                    .strip_suffix(&[0])
                    .ok_or("ROS CDR 字符串缺少结束符")?;
                if bound.is_some_and(|limit| bytes.len() > limit) || bytes.contains(&0) {
                    return Err("ROS CDR 字符串内容或长度无效".into());
                }
                let string =
                    std::str::from_utf8(bytes).map_err(|_| "ROS CDR 字符串不是有效 UTF-8")?;
                Ok(Value::String(string.to_owned()))
            }
            Type::Structure(name) => {
                let definition = self
                    .schema
                    .definitions
                    .get(name)
                    .ok_or("ROS CDR 嵌套消息缺少定义")?;
                self.structure(definition, reader, depth)
            }
            Type::Sequence(item, bound) => self.collection(reader, item, |state, reader| {
                let size = reader.u32()? as usize;
                if bound.is_some_and(|limit| size > limit) {
                    return Err("ROS CDR 序列超过 schema 上限".into());
                }
                state.items(reader, item, size, &[], depth + 1)
            }),
            Type::Array(item, dimensions) => self.collection(reader, item, |state, reader| {
                state.items(reader, item, dimensions[0], &dimensions[1..], depth + 1)
            }),
        }
    }

    fn collection(
        &mut self,
        reader: &mut Reader<'_>,
        item: &Type,
        read: impl FnOnce(&mut Self, &mut Reader<'_>) -> Result<Value, String>,
    ) -> Result<Value, String> {
        if reader.version == Version::Cdr2
            && !matches!(Self::resolve_alias(self.schema, item)?, Type::Scalar(_))
        {
            let mut region = reader.delimiter()?;
            let value = read(self, &mut region)?;
            region.done()?;
            Ok(value)
        } else {
            read(self, reader)
        }
    }

    fn items(
        &mut self,
        reader: &mut Reader<'_>,
        item: &Type,
        len: usize,
        remaining_dimensions: &[usize],
        depth: usize,
    ) -> Result<Value, String> {
        if len > self.budget || depth > MAX_DEPTH {
            return Err("ROS CDR 集合大小或深度超出脱敏预算".into());
        }
        let mut items = Vec::new();
        for _ in 0..len {
            let value = if let Some((&len, rest)) = remaining_dimensions.split_first() {
                self.spend(1)?;
                self.items(reader, item, len, rest, depth + 1)?
            } else {
                self.value(item, reader, depth)?
            };
            items.push(value);
        }
        Ok(Value::Array(items))
    }
}

enum Header {
    Member {
        id: u32,
        size: usize,
        must_understand: bool,
    },
    Ignore(usize),
    End,
}

#[derive(Clone, Copy)]
struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
    origin: usize,
    endian: bool,
    version: Version,
}

impl<'a> Reader<'a> {
    fn is_empty(&self) -> bool {
        self.pos == self.bytes.len()
    }

    fn done(&self) -> Result<(), &'static str> {
        self.is_empty()
            .then_some(())
            .ok_or("ROS CDR 区间有未被 schema 覆盖的字节")
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8], &'static str> {
        let end = self.pos.checked_add(count).ok_or("ROS CDR 长度溢出")?;
        let bytes = self.bytes.get(self.pos..end).ok_or("ROS CDR 负载截断")?;
        self.pos = end;
        Ok(bytes)
    }

    fn align(&mut self, width: usize) -> Result<(), &'static str> {
        let width = match self.version {
            Version::Cdr1 => width,
            Version::Cdr2 => width.min(4),
        };
        let offset = self.pos - self.origin;
        self.take((width - offset % width) % width)?;
        Ok(())
    }

    fn region(&mut self, size: usize, reset_origin: bool) -> Result<Self, &'static str> {
        let mut child = *self;
        self.take(size)?;
        child.bytes = &self.bytes[..self.pos];
        if reset_origin {
            child.origin = child.pos;
        }
        Ok(child)
    }

    fn delimiter(&mut self) -> Result<Self, &'static str> {
        let size = self.u32()? as usize;
        self.region(size, false)
    }

    fn integer<const N: usize>(&mut self) -> Result<[u8; N], &'static str> {
        self.align(N)?;
        let mut bytes = [0; N];
        bytes.copy_from_slice(self.take(N)?);
        if !self.endian {
            bytes.reverse();
        }
        Ok(bytes)
    }

    fn u16(&mut self) -> Result<u16, &'static str> {
        Ok(u16::from_le_bytes(self.integer()?))
    }

    fn u32(&mut self) -> Result<u32, &'static str> {
        Ok(u32::from_le_bytes(self.integer()?))
    }

    fn parameter(&mut self) -> Result<Header, &'static str> {
        self.align(4)?;
        let flags = self.u16()?;
        let size = self.u16()? as usize;
        if flags & 0x8000 != 0 {
            return Err("ROS PL_CDR 使用实现专用参数扩展");
        }
        let id = flags & 0x3fff;
        let must_understand = flags & 0x4000 != 0;
        match id {
            CDR1_EXTENDED if size == 8 => {
                let flags = self.u32()?;
                if flags & 0xb000_0000 != 0 {
                    return Err("ROS PL_CDR 扩展参数标志不受支持");
                }
                let size = self.u32()? as usize;
                Ok(Header::Member {
                    id: flags & MEMBER_ID_MASK,
                    size,
                    must_understand: flags & 0x4000_0000 != 0,
                })
            }
            CDR1_LIST_END if size == 0 => Ok(Header::End),
            CDR1_IGNORE => Ok(Header::Ignore(size)),
            0..=0x3f00 => Ok(Header::Member {
                id: u32::from(id),
                size,
                must_understand,
            }),
            _ => Err("ROS PL_CDR 参数头无效"),
        }
    }

    fn enhanced_member(&mut self) -> Result<Header, &'static str> {
        let flags = self.u32()?;
        let code = (flags >> 28) & 7;
        let size = match code {
            0..=3 => 1_usize << code,
            4 => self.u32()? as usize,
            _ => {
                // LC 5–7 reuse NEXTINT as the first word of the member.
                let mut lookahead = *self;
                (lookahead.u32()? as usize)
                    .checked_mul(1_usize << if code == 5 { 0 } else { code - 4 })
                    .and_then(|size| size.checked_add(4))
                    .ok_or("ROS PL_CDR2 成员长度溢出")?
            }
        };
        Ok(Header::Member {
            id: flags & MEMBER_ID_MASK,
            size,
            must_understand: flags & 0x8000_0000 != 0,
        })
    }

    fn boolean(&mut self) -> Result<bool, &'static str> {
        match self.take(1)?[0] {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err("ROS CDR 布尔值无效"),
        }
    }

    fn scalar(&mut self, primitive: &Prim) -> Result<Value, &'static str> {
        Ok(match primitive {
            Prim::Bool => Value::Bool(self.boolean()?),
            Prim::Int8 => json!(self.take(1)?[0] as i8),
            Prim::Uint8 => json!(self.take(1)?[0]),
            Prim::Int16 => json!(i16::from_le_bytes(self.integer()?)),
            Prim::Uint16 => json!(self.u16()?),
            Prim::Int32 => json!(i32::from_le_bytes(self.integer()?)),
            Prim::Uint32 => json!(self.u32()?),
            Prim::Int64 => json!(i64::from_le_bytes(self.integer()?)),
            Prim::Uint64 => json!(u64::from_le_bytes(self.integer()?)),
            Prim::Float32 => float(f64::from(f32::from_le_bytes(self.integer()?))),
            Prim::Float64 => float(f64::from_le_bytes(self.integer()?)),
            _ => return Err("ROS CDR 标量类型不受支持"),
        })
    }
}

fn float(value: f64) -> Value {
    if value.is_finite() {
        json!(value)
    } else {
        Value::String(
            if value.is_nan() {
                "nan"
            } else if value.is_sign_negative() {
                "-inf"
            } else {
                "inf"
            }
            .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn idl(definition: &str) -> IdlDecoder {
        IdlDecoder::new(
            "demo/msg/Frame",
            format!("module demo {{ module msg {{ {definition} }}; }};").as_bytes(),
        )
        .unwrap()
    }

    #[test]
    fn bundled_idl_with_ros_generated_typedefs_and_comments() {
        let schema =
            "================================================================================\n\
            IDL: demo/msg/Frame\n\
            /* a commented directive must be ignored\n\
            #include \"invalid/msg/Missing.idl\"\n\
            */\n\
            #include \"demo/msg/Actor.idl\"\n\
            module demo { module msg {\n\
              typedef demo::msg::Actor Actor;\n\
              typedef Actor Pair[2];\n\
              @verbatim(language=\"comment\", text=\"recording metadata\")\n\
              struct Frame { Pair actors; @unit(value=\"m/s\") @default(value=0) long speed; };\n\
            }; };\n\
            ================================================================================\n\
            IDL: demo/msg/Actor\n\
            module demo { module msg { struct Actor { octet id; }; }; };\n";
        // The alias and source type have different names in generated ROS IDL.
        let schema = schema
            .replace("Actor Actor;", "Actor ActorAlias;")
            .replace("typedef Actor Pair", "typedef ActorAlias Pair");
        let decoder = IdlDecoder::new("demo/msg/Frame", schema.as_bytes()).unwrap();
        let body = [0, 1, 0, 0, 11, 12, 88, 99, 4, 0, 0, 0];
        assert_eq!(
            decoder.decode(&body).unwrap(),
            json!({"actors":[{"id":11},{"id":12}],"speed":4})
        );
        let missing = schema.replace("demo/msg/Actor.idl", "demo/msg/Unknown.idl");
        assert!(IdlDecoder::new("demo/msg/Frame", missing.as_bytes()).is_err());
        let duplicate = schema.replace("ActorAlias;", "Actor;");
        assert!(IdlDecoder::new("demo/msg/Frame", duplicate.as_bytes()).is_err());
    }

    #[test]
    fn plain_cdr2_uses_four_byte_alignment_and_delimits_nonprimitive_sequences() {
        let decoder = idl("typedef long Word; struct Frame { octet tag; uint64 count; sequence<string<8>, 2> labels; sequence<Word, 2> values; };");
        let bytes = [
            [0, 7, 0, 0, 9, 1, 2, 3].as_slice(),
            &u64::MAX.to_le_bytes(),
            &10u32.to_le_bytes(), // DHEADER covers count and one string, excluding trailing alignment.
            &1u32.to_le_bytes(),
            &2u32.to_le_bytes(),
            b"x\0",
            &[7, 8],             // Alignment to the next sequence length.
            &1u32.to_le_bytes(), // Primitive sequence has no DHEADER.
            &(-15i32).to_le_bytes(),
        ]
        .concat();
        let expected = json!({"tag":9,"count":u64::MAX,"labels":["x"],"values":[-15]});
        assert_eq!(decoder.decode(&bytes).unwrap(), expected);
        for end in 0..bytes.len() {
            assert!(decoder.decode(&bytes[..end]).is_err(), "cut at {end}");
        }
        let mut bad = bytes.clone();
        bad[16] = 11;
        assert!(decoder.decode(&bad).is_err());
        let mut bad = bytes.clone();
        bad[20] = 3;
        assert!(decoder.decode(&bad).is_err());
        let mut bad = bytes.clone();
        bad[1] = 0x11;
        assert_eq!(decoder.decode(&bad).unwrap(), expected);
    }

    #[test]
    fn unspecified_idl_uses_the_cdr2_positional_root_representation() {
        let schema = idl("struct Actor { octet id; }; struct Frame { Actor actor; };");
        let delimited = [
            0, 9, 0, 0, 5, 0, 0, 0, // Root DHEADER.
            1, 0, 0, 0, 9, // Nested DHEADER and one member.
        ];
        let plain = [0, 7, 0, 0, 9];
        let expected = json!({"actor":{"id":9}});
        assert_eq!(schema.decode(&delimited).unwrap(), expected);
        assert_eq!(schema.decode(&plain).unwrap(), expected);
        let mutable = [0, 0x0b, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 9];
        assert!(schema.decode(&mutable).is_err());
    }

    #[test]
    fn appendable_and_optional_match_cdr_representation() {
        let decoder = idl("@appendable struct Frame { @optional octet omitted; @optional long value; octet tag; };");
        let body = [
            0, 8, 0, 3, 0, 0, 0, 9, // Big endian DHEADER and three RTPS padding bytes.
            0, 1, 90, 91, 0, 0, 0, 3, 5, 92, 93, 94,
        ];
        assert_eq!(decoder.decode(&body).unwrap(), json!({"value":3,"tag":5}));
        assert_eq!(
            decoder.decode(&body[..17]).unwrap(),
            json!({"value":3,"tag":5})
        );
        let mut malformed = body;
        malformed[1] = 6;
        assert!(decoder.decode(&malformed).is_err());
        malformed = body;
        malformed[8] = 2;
        assert!(decoder.decode(&malformed).is_err());
        malformed = body;
        malformed[7] = 10;
        assert!(decoder.decode(&malformed).is_err());

        // XCDR1 optional members use the member header even within positional data.
        let body = [0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 4, 0, 3, 0, 0, 0, 5];
        assert_eq!(decoder.decode(&body).unwrap(), json!({"value":3,"tag":5}));
    }

    #[test]
    fn pl_cdr1_parameter_order_alignment_and_extended_member_id() {
        let decoder = idl("@mutable struct Frame { @id(1) uint64 count; @id(18000) octet tag; @optional long omitted; };");
        let bytes = [
            [0, 3, 0, 0, 1, 0, 8, 0].as_slice(), // User member ID one.
            &u64::MAX.to_le_bytes(),             // The member has a fresh alignment origin.
            &[1, 127, 8, 0],
            &18_000u32.to_le_bytes(),
            &1u32.to_le_bytes(),
            &[9, 90, 91, 92, 2, 127, 0, 0],
        ]
        .concat();
        assert_eq!(
            decoder.decode(&bytes).unwrap(),
            json!({"count":u64::MAX,"tag":9})
        );
        let mut malformed = bytes.clone();
        malformed[18] = 4; // Extended header requires 8 bytes.
        assert!(decoder.decode(&malformed).is_err());
        let mut malformed = bytes.clone();
        malformed[4] = 15;
        malformed[5] = 0x40;
        assert!(decoder.decode(&malformed).is_err()); // Unknown must-understand.
        assert!(decoder.decode(&bytes[..bytes.len() - 4]).is_err()); // Missing terminator.
    }

    #[test]
    fn pl_cdr2_length_codes_and_duplicate_member_rejection() {
        let decoder = idl("@mutable struct Frame {
          @id(9) octet tag;
          @id(1) string label;
          sequence<long> measurements;
          sequence<double> rates;
          sequence<octet> raw;
          @optional boolean omitted;
        };");
        let fields = [
            &0x6000_0002u32.to_le_bytes()[..], // LC6 reuses count and has four byte values.
            &1u32.to_le_bytes(),
            &123i32.to_le_bytes(),
            &0x4000_0001u32.to_le_bytes(), // LC4 with explicit byte size.
            &6u32.to_le_bytes(),
            &2u32.to_le_bytes(),
            b"m\0",
            &[88, 89],
            &0x5000_0004u32.to_le_bytes(),
            &3u32.to_le_bytes(),
            &[11, 12, 13, 90],
            &0x7000_0003u32.to_le_bytes(), // LC7 reuses count and has eight byte values.
            &1u32.to_le_bytes(),
            &3.5_f64.to_le_bytes(),
            &9u32.to_le_bytes(), // LC0 with one byte.
            &[7, 0, 0, 0],
            &0x2000_00feu32.to_le_bytes(), // Unknown optional field, skipped.
            b"hide",
        ]
        .concat();
        let bytes = [
            [0, 0x13, 0, 0].as_slice(),
            &(fields.len() as u32).to_le_bytes(),
            &fields,
        ]
        .concat();
        assert_eq!(
            decoder.decode(&bytes).unwrap(),
            json!({"measurements":[123],"label":"m","tag":7,"rates":[3.5],"raw":[11,12,13]})
        );
        let mut malformed = bytes.clone();
        let last_header = bytes.len() - 8;
        malformed[last_header + 3] |= 0x80;
        assert!(decoder.decode(&malformed).is_err());
        malformed = bytes.clone();
        malformed[last_header..last_header + 4].copy_from_slice(&0x2000_0009u32.to_le_bytes());
        assert!(decoder.decode(&malformed).is_err());
        malformed = bytes.clone();
        malformed[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(decoder.decode(&malformed).is_err());
        for end in 0..bytes.len() {
            assert!(decoder.decode(&bytes[..end]).is_err(), "cut at {end}");
        }
    }

    #[test]
    fn msg_plain_cdr2_and_incorrect_encodings() {
        let registry = TypeRegistry::from_sources([(
            "demo/msg/Frame".into(),
            "uint8 tag\nfloat64 value\n".into(),
        )]);
        let decoder = IdlDecoder::from_ros2_msg("demo/msg/Frame", &registry).unwrap();
        let mut bytes = [
            vec![0, 7, 0, 0, 21, 88, 89, 90],
            3.25_f64.to_le_bytes().to_vec(),
        ]
        .concat();
        assert_eq!(
            decoder.decode(&bytes).unwrap(),
            json!({"tag":21,"value":3.25})
        );
        bytes[1] = 0x0b;
        assert!(decoder.decode(&bytes).is_err());
    }
}
