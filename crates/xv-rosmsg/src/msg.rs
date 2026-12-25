//! ROS1/ROS2 .msg 定义解析（文本格式）→ 字段布局表。
//!
//! 支持：
//! - 基础类型：bool/int8..int64/uint8..uint64/float32/float64/string/byte/char
//! - ROS1 特殊：time、duration、Header（= std_msgs/Header）
//! - ROS2 特殊：builtin_interfaces/Time、builtin_interfaces/Duration
//! - 定长数组 `T[N]`、变长数组 `T[]`、ROS2 `sequence<T>`、有界 `T[<=N]`
//! - 嵌套消息（类型名解析到注册表）
//! - 注释（`#` 后）、常量行（`T NAME=value`）忽略

use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Prim {
    Bool,
    Int8,
    Uint8,
    Int16,
    Uint16,
    Int32,
    Uint32,
    Int64,
    Uint64,
    Float32,
    Float64,
    String,
    /// 2 × int32/uint32（sec, nsec）
    Time,
    Duration,
}

impl Prim {
    /// 按 ROS1 的语义认基础类型名（`byte` 当作 `int8`）。带方言的版本见 [`Prim::from_name_in`]。
    pub fn from_name(s: &str) -> Option<Prim> {
        Self::from_name_in(s, Dialect::Ros1)
    }

    /// 按方言认基础类型名。两边的差别只在 `byte`：ROS1 里它是 `int8` 的别名，ROS2 里是 `uint8` 的别名
    ///（`char` 两边都是 `uint8`）。
    pub fn from_name_in(s: &str, dialect: Dialect) -> Option<Prim> {
        if s == "byte" {
            return Some(if dialect == Dialect::Ros1 {
                Prim::Int8
            } else {
                Prim::Uint8
            });
        }
        Some(match s {
            "bool" => Prim::Bool,
            "int8" => Prim::Int8,
            "uint8" | "char" => Prim::Uint8,
            "int16" => Prim::Int16,
            "uint16" => Prim::Uint16,
            "int32" => Prim::Int32,
            "uint32" => Prim::Uint32,
            "int64" => Prim::Int64,
            "uint64" => Prim::Uint64,
            "float32" => Prim::Float32,
            "float64" => Prim::Float64,
            "string" => Prim::String,
            "time"
            | "builtin_interfaces/Time"
            | "builtin_interfaces/msg/Time"
            | "rosgraph_msgs/Clock" => Prim::Time,
            "duration" | "builtin_interfaces/Duration" | "builtin_interfaces/msg/Duration" => {
                Prim::Duration
            }
            _ => return None,
        })
    }
    /// 基础类型的字节宽度（string/time 等变长返回 None）。
    pub fn fixed_size(&self) -> Option<usize> {
        Some(match self {
            Prim::Bool | Prim::Int8 | Prim::Uint8 => 1,
            Prim::Int16 | Prim::Uint16 => 2,
            Prim::Int32 | Prim::Uint32 | Prim::Float32 => 4,
            Prim::Int64 | Prim::Uint64 | Prim::Float64 => 8,
            Prim::Time | Prim::Duration => 8,
            Prim::String => return None,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FieldType {
    Prim(Prim),
    /// 嵌套消息类型（在注册表中查找）
    Nested(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ArraySpec {
    None,
    /// 定长 T[N]
    Fixed(usize),
    /// 变长 T[] / sequence<T>
    Variable,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Field {
    pub name: String,
    pub ty: FieldType,
    pub array: ArraySpec,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MessageDef {
    pub name: String,
    pub fields: Vec<Field>,
}

/// .msg 文本的方言。两边的差别只在 `byte`（见 [`Prim::from_name_in`]）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dialect {
    Ros1,
    Ros2,
}

impl Dialect {
    /// 由 schema 编码判断（`ros1msg` / `ros2msg`）；认不出的按 ROS2。
    pub fn from_encoding(encoding: &str) -> Self {
        if encoding.eq_ignore_ascii_case("ros1msg") {
            Dialect::Ros1
        } else {
            Dialect::Ros2
        }
    }
}

/// 类型注册表：全名 → 定义。全名是定义给出的写法（`geometry_msgs/msg/Pose`，ROS1 是 `geometry_msgs/Pose`）。
///
/// 查找按全名；只有短名时（定义里写 `Pose pose`，或者调用方只给了短名）先按「同一个包」解释，
/// 再看短名是不是只有一个包在用——两个包都有 `Pose` 时不猜，返回 None（见 [`TypeRegistry::resolve`]）。
#[derive(Clone, Debug, Default)]
pub struct TypeRegistry {
    defs: HashMap<String, MessageDef>,
    /// 短名 → 用了它的全名
    by_short: HashMap<String, Vec<String>>,
}

/// 去掉包名前缀的短名（`sensor_msgs/PointCloud2` → `PointCloud2`）。
pub fn short_name(t: &str) -> &str {
    t.rsplit('/').next().unwrap_or(t)
}

impl TypeRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// 从 (类型名, .msg 文本) 列表构建，按 ROS1 的语义；没有给出 `Header` 的定义时补内置的。
    /// 带方言的版本见 [`TypeRegistry::insert_in`]。
    pub fn from_sources<I: IntoIterator<Item = (String, String)>>(sources: I) -> Self {
        let mut reg = TypeRegistry::new();
        for (name, text) in sources {
            reg.insert(&name, &text);
        }
        if reg.get("std_msgs/Header").is_none() {
            reg.insert(
                "std_msgs/Header",
                "uint32 seq\ntime stamp\nstring frame_id\n",
            );
        }
        reg
    }

    pub fn get(&self, name: &str) -> Option<&MessageDef> {
        self.resolve(name, None)
    }

    /// 按名字找定义。
    ///
    /// - 带包名的（`geometry_msgs/msg/Pose`）按全名找；ROS2 的 `pkg/msg/Type` 与老写法 `pkg/Type` 是同一个类型；
    /// - 不带包名的（`Pose`、`Header`）：`in_pkg` 是引用它的那份定义所在的包，先按同包解释；
    ///   `Header` 是 `std_msgs/Header` 的固定别名；再不然短名只有一个包在用就用它，多个包同名则不猜。
    pub fn resolve(&self, name: &str, in_pkg: Option<&str>) -> Option<&MessageDef> {
        let name = name.trim();
        let by_full = |full: &str| -> Option<&MessageDef> {
            self.defs.get(full).or_else(|| match full.split_once('/') {
                Some((pkg, ty)) if ty.starts_with("msg/") => {
                    self.defs.get(&format!("{}/{}", pkg, &ty[4..]))
                }
                Some((pkg, ty)) => self.defs.get(&format!("{pkg}/msg/{ty}")),
                None => None,
            })
        };
        if name.contains('/') {
            return by_full(name);
        }
        if name == "Header" {
            if let Some(d) = by_full("std_msgs/Header") {
                return Some(d);
            }
        }
        if let Some(pkg) = in_pkg {
            if let Some(d) = by_full(&format!("{pkg}/{name}")) {
                return Some(d);
            }
        }
        let cands = self.by_short.get(name)?;
        if cands.len() == 1 {
            by_full(&cands[0])
        } else {
            None
        }
    }

    /// 加一份定义，按 ROS1 的语义（`byte` 是 `int8`）。带方言的版本见 [`TypeRegistry::insert_in`]。
    pub fn insert(&mut self, name: &str, text: &str) {
        self.insert_in(name, text, Dialect::Ros1);
    }

    /// 加一份定义。`name` 用全名（`geometry_msgs/msg/Pose`）；`dialect` 决定 `byte` 的语义。
    pub fn insert_in(&mut self, name: &str, text: &str, dialect: Dialect) {
        let full = name.trim();
        let def = parse_msg_in(full, text, dialect);
        let users = self
            .by_short
            .entry(short_name(full).to_string())
            .or_default();
        if !users.iter().any(|u| u == full) {
            users.push(full.to_string());
        }
        self.defs.insert(full.to_string(), def);
    }

    pub fn len(&self) -> usize {
        self.defs.len()
    }
    pub fn is_empty(&self) -> bool {
        self.defs.is_empty()
    }
}

/// 解析 .msg 文本（ROS1/ROS2 通用子集），按 ROS1 的语义（`byte` 是 `int8`）。
/// 带方言的版本见 [`parse_msg_in`]。
pub fn parse_msg(name: &str, text: &str) -> MessageDef {
    parse_msg_in(name, text, Dialect::Ros1)
}

/// 解析 .msg 文本（ROS1/ROS2 通用子集）。
pub fn parse_msg_in(name: &str, text: &str, dialect: Dialect) -> MessageDef {
    let mut fields = Vec::new();
    for raw in text.lines() {
        // 去注释
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let Some((ty_tok, name_tok, after_name)) = first_two_tokens(line) else {
            continue;
        };
        // 常量定义：TYPE NAME=VALUE。等号出现在名字里（`int8 OK=0`）或名字后面（`int32 OK = 0`）
        // 都是常量，跳过。有界字符串的 `string<=32` 里那个等号在类型记号里，不受影响
        if name_tok.contains('=') || after_name.trim_start().starts_with('=') {
            continue;
        }

        let (ty_str, array) = parse_type(ty_tok);
        let ty = match Prim::from_name_in(ty_str, dialect) {
            Some(p) => FieldType::Prim(p),
            None => FieldType::Nested(ty_str.to_string()),
        };
        fields.push(Field {
            name: name_tok.to_string(),
            ty,
            array,
        });
    }
    MessageDef {
        name: name.to_string(),
        fields,
    }
}

/// 一行的前两个空白分隔的记号，以及第二个记号之后的原文。
fn first_two_tokens(line: &str) -> Option<(&str, &str, &str)> {
    let (ty, after_ty) = line.split_once(char::is_whitespace)?;
    let after_ty = after_ty.trim_start();
    let end = after_ty.find(char::is_whitespace).unwrap_or(after_ty.len());
    let (name, after_name) = after_ty.split_at(end);
    Some((ty, name, after_name))
}

/// 解析类型记号：`float32`、`float32[3]`、`float32[]`、`sequence<float32>`、`string<=16`
fn parse_type(tok: &str) -> (&str, ArraySpec) {
    // ROS2 sequence<T>
    if let Some(inner) = tok
        .strip_prefix("sequence<")
        .and_then(|s| s.strip_suffix('>'))
    {
        return (inner.trim(), ArraySpec::Variable);
    }
    if let Some(idx) = tok.find('[') {
        let base = &tok[..idx];
        let tail = &tok[idx + 1..];
        let inner = tail.trim_end_matches(']');
        if inner.is_empty() || inner.starts_with("<=") {
            return (base, ArraySpec::Variable);
        }
        let n = inner.parse::<usize>().unwrap_or(0);
        return (base, ArraySpec::Fixed(n));
    }
    // ROS2 有界字符串 string<=16
    if let Some((base, _bound)) = tok.split_once("<=") {
        return (base, ArraySpec::None);
    }
    (tok, ArraySpec::None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_basic() {
        let d = parse_msg(
            "Test",
            "# comment\nfloat32 x\nint32[3] arr\nstring name\nbool[] flags\n",
        );
        assert_eq!(d.fields.len(), 4);
        assert_eq!(d.fields[0].name, "x");
        assert_eq!(d.fields[0].ty, FieldType::Prim(Prim::Float32));
        assert_eq!(d.fields[1].array, ArraySpec::Fixed(3));
        assert_eq!(d.fields[2].ty, FieldType::Prim(Prim::String));
        assert_eq!(d.fields[3].array, ArraySpec::Variable);
    }

    #[test]
    fn parse_ros2_sequence_and_bound() {
        let d = parse_msg("T", "sequence<float64> data\nstring<=32 label\n");
        assert_eq!(d.fields[0].array, ArraySpec::Variable);
        assert_eq!(d.fields[0].ty, FieldType::Prim(Prim::Float64));
        assert_eq!(d.fields[1].ty, FieldType::Prim(Prim::String));
        assert_eq!(d.fields[1].array, ArraySpec::None);
    }

    #[test]
    fn parse_constants_skipped() {
        let d = parse_msg("T", "int8 STATUS_OK=0\nint8 STATUS_ERR=1\nfloat32 value\n");
        assert_eq!(d.fields.len(), 1);
        assert_eq!(d.fields[0].name, "value");
    }

    #[test]
    fn nested_types() {
        let reg = TypeRegistry::from_sources(vec![
            (
                "std_msgs/Header".to_string(),
                "uint32 seq\ntime stamp\nstring frame_id\n".to_string(),
            ),
            (
                "my_msgs/Pose".to_string(),
                "float64 x\nfloat64 y\n".to_string(),
            ),
            (
                "my_msgs/Wrapper".to_string(),
                "my_msgs/Pose pose\nHeader header\n".to_string(),
            ),
        ]);
        let def = reg.get("Wrapper").unwrap();
        assert_eq!(def.fields.len(), 2);
        assert!(matches!(def.fields[0].ty, FieldType::Nested(_)));
        assert!(reg.get("Pose").is_some());
    }
}
