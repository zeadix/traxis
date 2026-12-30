use super::{parse_ros_definition, Definition};
use crate::{Dialect, Prim, TypeRegistry, Wire};

impl Definition<'_> {
    /// Strict .msg registry for data transforms that must know the complete
    /// positional layout. Presentation decoding can continue to use its
    /// permissive schema parser for incomplete recordings.
    pub fn strict_registry(&self, wire: Wire) -> Result<TypeRegistry, &'static str> {
        let dialect = match (wire, self.encoding.to_ascii_lowercase().as_str()) {
            (Wire::Ros1, "ros1msg" | "msg") => Dialect::Ros1,
            (Wire::Cdr, "ros2msg" | "msg") => Dialect::Ros2,
            _ => return Err("二进制脱敏需要与消息编码匹配的 ROS .msg 定义"),
        };
        let text = std::str::from_utf8(self.text).map_err(|_| "ROS 定义必须为 UTF-8")?;
        if !type_name(self.type_name) {
            return Err("ROS 根类型名称无效");
        }
        if let Some(first) = text.lines().map(str::trim).find(|line| !line.is_empty()) {
            if !first.starts_with('#')
                && !first.chars().any(char::is_whitespace)
                && first != self.type_name
            {
                return Err("ROS 定义首行类型与 schema 不符");
            }
        }
        let mut reg = TypeRegistry::new();
        for (name, source) in parse_ros_definition(text, self.type_name) {
            if !type_name(&name) || reg.get(&name).is_some() {
                return Err("ROS 定义中的类型名称无效或重复");
            }
            validate_layout(&source)?;
            reg.insert_in(&name, &source, dialect);
        }
        if reg.get(self.type_name).is_none() {
            return Err("ROS 定义缺少根类型");
        }
        if reg.get("std_msgs/Header").is_none() {
            let header = match dialect {
                Dialect::Ros1 => "uint32 seq\ntime stamp\nstring frame_id\n",
                Dialect::Ros2 => "builtin_interfaces/Time stamp\nstring frame_id\n",
            };
            reg.insert_in("std_msgs/Header", header, dialect);
        }
        Ok(reg)
    }
}

fn identifier(s: &str) -> bool {
    let mut chars = s.bytes();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == b'_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

fn type_name(s: &str) -> bool {
    s.split('/').all(identifier)
}

/// Validate layout syntax before accepting the permissive presentation parser's result.
fn validate_layout(text: &str) -> Result<(), &'static str> {
    let mut fields = std::collections::HashSet::new();
    let valid_type = |ty: &str| {
        type_name(ty)
            || ty
                .strip_prefix("string<=")
                .is_some_and(|n| n.parse::<usize>().is_ok())
    };
    for raw in text.lines() {
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut tokens = line.split_whitespace();
        let ty = tokens.next().unwrap();
        let name = tokens.next().ok_or("ROS 字段声明格式无效")?;
        let assigned = tokens.next().is_some_and(|token| token.starts_with('='));
        let valid = if let Some(inner) = ty
            .strip_prefix("sequence<")
            .and_then(|s| s.strip_suffix('>'))
        {
            valid_type(inner)
        } else if let Some((item, range)) = ty.split_once('[') {
            valid_type(item)
                && range.strip_suffix(']').is_some_and(|n| {
                    n.is_empty() || n.strip_prefix("<=").unwrap_or(n).parse::<usize>().is_ok()
                })
        } else {
            valid_type(ty)
        };
        if !valid || ty.starts_with("rosgraph_msgs/Clock") || ty.contains("<rosgraph_msgs/Clock") {
            return Err("ROS 字段类型声明无效或不受支持");
        }
        let field = name.split_once('=').map_or(name, |(field, _)| field);
        if !identifier(field) || !fields.insert(field) {
            return Err("ROS 字段名称无效或重复");
        }
        if (name.contains('=') || assigned)
            && (!type_name(ty) || Prim::from_name_in(ty, Dialect::Ros2).is_none())
        {
            return Err("ROS 常量类型不受支持");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_registry_does_not_silently_accept_unsupported_layouts() {
        for text in [
            "int32[bad] values\n",
            "uint16 value\nuint32 value\n",
            "bogus\nint32 value\n",
            "int32 value\nint64\n",
        ] {
            let def = Definition {
                type_name: "demo/msg/Frame",
                encoding: "ros2msg",
                text: text.as_bytes(),
            };
            assert!(def.strict_registry(crate::Wire::Cdr).is_err(), "{text}");
        }
        for encoding in ["ros2idl", "ros1msg"] {
            let def = Definition {
                type_name: "demo/msg/Frame",
                encoding,
                text: b"int32 value\n",
            };
            assert!(def.strict_registry(crate::Wire::Cdr).is_err(), "{encoding}");
        }
    }
}
