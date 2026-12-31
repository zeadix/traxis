//! 表驱动解码：按 MessageDef 把字节解成 serde_json::Value。
//!
//! - CDR（ROS2）：4 字节封装头后按 4/8 字节对齐，字符串为 u32 长度 + 字节
//! - ROS1 bag 序列化：无对齐，字符串为 u32 长度 + 字节，time 为 2×u32
//!
//! 未知类型/越界返回 Err（不 panic）。

use crate::msg::{ArraySpec, FieldType, MessageDef, Prim, TypeRegistry};
use serde_json::{json, Map, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wire {
    /// ROS2 CDR（含封装头 + 对齐）
    Cdr,
    /// ROS1 bag 序列化（无对齐）
    Ros1,
}

pub struct Decoder<'a> {
    reg: &'a TypeRegistry,
    #[cfg(not(target_arch = "wasm32"))]
    uint8_prefix: Option<usize>,
}

impl<'a> Decoder<'a> {
    pub fn new(reg: &'a TypeRegistry) -> Self {
        Self {
            reg,
            #[cfg(not(target_arch = "wasm32"))]
            uint8_prefix: None,
        }
    }

    /// For numeric summaries only. Read and bounds-check every uint8 array,
    /// but materialize at most `limit` elements of each as JSON numbers.
    /// All other field types and the default decoder retain the full values.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn with_uint8_array_prefix(mut self, limit: usize) -> Self {
        self.uint8_prefix = Some(limit);
        self
    }

    /// 解码顶层消息。
    pub fn decode(&self, type_name: &str, buf: &[u8], wire: Wire) -> Result<Value, String> {
        let def = self
            .reg
            .get(type_name)
            .ok_or_else(|| format!("未知消息类型：{type_name}"))?;
        let mut r = Reader::new(buf, wire);
        if wire == Wire::Cdr {
            // 封装头：0x00 + 0x01(LE)/0x00(BE) + 2 保留
            if buf.len() < 4 {
                return Err("CDR 过短".into());
            }
            r.pos = 4;
            r.base = 4;
            r.le = matches!(buf[1], 0x01 | 0x03);
        }
        self.read_message(def, &mut r)
    }

    /// 这份定义所在的包：字段类型只写了短名时（`Pose pose`）按同一个包解释
    fn package_of(def: &MessageDef) -> &str {
        def.name.split('/').next().unwrap_or("")
    }

    fn read_message(&self, def: &MessageDef, r: &mut Reader) -> Result<Value, String> {
        let mut obj = Map::new();
        let pkg = Self::package_of(def);
        for f in &def.fields {
            let v = self.read_field(f, pkg, r)?;
            obj.insert(f.name.clone(), v);
        }
        Ok(Value::Object(obj))
    }

    fn read_field(
        &self,
        f: &crate::msg::Field,
        pkg: &str,
        r: &mut Reader,
    ) -> Result<Value, String> {
        #[cfg(not(target_arch = "wasm32"))]
        if let (FieldType::Prim(Prim::Uint8), Some(limit)) = (&f.ty, self.uint8_prefix) {
            // Every bit pattern is valid for uint8 and alignment is one.
            // Consume the whole slice even when only its prefix is requested,
            // so later fields see the original CDR alignment and wire offsets.
            let n = match f.array {
                ArraySpec::None => return self.read_type(&f.ty, pkg, r),
                ArraySpec::Fixed(n) => n,
                ArraySpec::Variable => {
                    r.align(4);
                    r.u32()? as usize
                }
            };
            if n > r.remaining() {
                return Err(format!("数组长度非法：{} (字段 {})", n, f.name));
            }
            let data = r.bytes(n)?;
            return Ok(Value::Array(
                data.iter().take(limit).copied().map(Value::from).collect(),
            ));
        }
        match &f.array {
            ArraySpec::None => self.read_type(&f.ty, pkg, r),
            ArraySpec::Fixed(n) => {
                let mut arr = Vec::with_capacity(*n);
                for _ in 0..*n {
                    arr.push(self.read_type(&f.ty, pkg, r)?);
                }
                Ok(Value::Array(arr))
            }
            ArraySpec::Variable => {
                r.align(4);
                let n = r.u32()? as usize;
                // 防越界：字符串按 1 字节、其它按最小宽度估算
                let min = match &f.ty {
                    FieldType::Prim(Prim::String) => 4,
                    FieldType::Prim(p) => p.fixed_size().unwrap_or(1),
                    FieldType::Nested(_) => 1,
                };
                if n.saturating_mul(min) > r.remaining() + min {
                    // 允许 n=0；否则视为非法长度
                    if n > 0 && n.saturating_mul(min) > r.remaining() + 4 {
                        return Err(format!("数组长度非法：{} (字段 {})", n, f.name));
                    }
                }
                let mut arr = Vec::with_capacity(n.min(1 << 20));
                for _ in 0..n {
                    arr.push(self.read_type(&f.ty, pkg, r)?);
                }
                Ok(Value::Array(arr))
            }
        }
    }

    fn read_type(&self, ty: &FieldType, pkg: &str, r: &mut Reader) -> Result<Value, String> {
        match ty {
            FieldType::Prim(p) => self.read_prim(p, r),
            FieldType::Nested(name) => {
                let def = self
                    .reg
                    .resolve(name, Some(pkg))
                    .ok_or_else(|| format!("未知嵌套类型：{name}（在 {pkg} 里）"))?;
                self.read_message(def, r)
            }
        }
    }

    fn read_prim(&self, p: &Prim, r: &mut Reader) -> Result<Value, String> {
        Ok(match p {
            Prim::Bool => Value::Bool(r.u8()? != 0),
            Prim::Int8 => json!(r.i8()?),
            Prim::Uint8 => json!(r.u8()?),
            Prim::Int16 => {
                r.align(2);
                json!(r.i16()?)
            }
            Prim::Uint16 => {
                r.align(2);
                json!(r.u16()?)
            }
            Prim::Int32 => {
                r.align(4);
                json!(r.i32()?)
            }
            Prim::Uint32 => {
                r.align(4);
                json!(r.u32()?)
            }
            Prim::Int64 => {
                r.align(8);
                json!(r.i64()?)
            }
            Prim::Uint64 => {
                r.align(8);
                json!(r.u64()?)
            }
            Prim::Float32 => {
                r.align(4);
                float_value(r.f32()? as f64)
            }
            Prim::Float64 => {
                r.align(8);
                float_value(r.f64()?)
            }
            Prim::String => {
                r.align(4);
                let n = r.u32()? as usize;
                let b = r.bytes(n)?;
                // 去掉尾部 NUL（部分实现会带）
                let s = b.strip_suffix(&[0u8]).unwrap_or(b);
                Value::String(String::from_utf8_lossy(s).into_owned())
            }
            Prim::Time | Prim::Duration => {
                r.align(4);
                let sec = r.i32()?;
                r.align(4);
                let nsec = r.u32()?;
                json!({ "sec": sec, "nanosec": nsec })
            }
        })
    }
}

/// 解出来的小数。有限的是 JSON 数；inf / -inf / nan 在 JSON 里没有写法，写成这三个字符串——
/// 原先变成 null，于是「值是无穷大」和「没有值」分不清，路径建议里这一项也没了
///（激光扫描 ranges 里 inf 表示「这个方向没打到东西」，是常态）。
fn float_value(f: f64) -> Value {
    if f.is_finite() {
        json!(f)
    } else if f.is_nan() {
        Value::String("nan".into())
    } else if f > 0.0 {
        Value::String("inf".into())
    } else {
        Value::String("-inf".into())
    }
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
    /// 对齐基准。CDR 的对齐是相对封装头之后的负载起点算的，所以等于封装头长度；
    /// 用含封装头的绝对偏移去对齐会让 8 字节类型整体错位 4 字节（封装头不是 8 的倍数）。
    base: usize,
    le: bool,
    wire: Wire,
}

impl<'a> Reader<'a> {
    fn new(buf: &'a [u8], wire: Wire) -> Self {
        Self {
            buf,
            pos: 0,
            base: 0,
            le: true,
            wire,
        }
    }

    fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    fn align(&mut self, n: usize) {
        if self.wire != Wire::Cdr {
            return; // ROS1 无对齐
        }
        let r = (self.pos - self.base) % n;
        if r != 0 {
            self.pos += n - r;
        }
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        if self.pos + n > self.buf.len() {
            return Err(format!(
                "越界读取：pos={} len={} 需要 {}",
                self.pos,
                self.buf.len(),
                n
            ));
        }
        let s = &self.buf[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }

    fn bytes(&mut self, n: usize) -> Result<&'a [u8], String> {
        self.take(n)
    }

    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }
    fn i8(&mut self) -> Result<i8, String> {
        Ok(self.u8()? as i8)
    }
    fn u16(&mut self) -> Result<u16, String> {
        let b = self.take(2)?;
        Ok(if self.le {
            u16::from_le_bytes(b.try_into().unwrap())
        } else {
            u16::from_be_bytes(b.try_into().unwrap())
        })
    }
    fn i16(&mut self) -> Result<i16, String> {
        Ok(self.u16()? as i16)
    }
    fn u32(&mut self) -> Result<u32, String> {
        let b = self.take(4)?;
        Ok(if self.le {
            u32::from_le_bytes(b.try_into().unwrap())
        } else {
            u32::from_be_bytes(b.try_into().unwrap())
        })
    }
    fn i32(&mut self) -> Result<i32, String> {
        Ok(self.u32()? as i32)
    }
    fn u64(&mut self) -> Result<u64, String> {
        let b = self.take(8)?;
        Ok(if self.le {
            u64::from_le_bytes(b.try_into().unwrap())
        } else {
            u64::from_be_bytes(b.try_into().unwrap())
        })
    }
    fn i64(&mut self) -> Result<i64, String> {
        Ok(self.u64()? as i64)
    }
    fn f32(&mut self) -> Result<f32, String> {
        Ok(f32::from_bits(self.u32()?))
    }
    fn f64(&mut self) -> Result<f64, String> {
        Ok(f64::from_bits(self.u64()?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reg() -> TypeRegistry {
        TypeRegistry::from_sources(vec![(
            "test_msgs/Simple".to_string(),
            "float32 x\nint32[2] pair\nstring label\n".to_string(),
        )])
    }

    /// 构造 ROS1 bag 风格字节（无对齐）
    fn ros1_bytes() -> Vec<u8> {
        let mut b = Vec::new();
        b.extend(1.5f32.to_le_bytes());
        b.extend(7i32.to_le_bytes());
        b.extend(9i32.to_le_bytes());
        let s = b"hello";
        b.extend((s.len() as u32).to_le_bytes());
        b.extend(s);
        b
    }

    #[test]
    fn decode_ros1_wire() {
        let r = reg();
        let d = Decoder::new(&r);
        let v = d.decode("Simple", &ros1_bytes(), Wire::Ros1).unwrap();
        assert_eq!(v["x"], 1.5);
        assert_eq!(v["pair"][0], 7);
        assert_eq!(v["pair"][1], 9);
        assert_eq!(v["label"], "hello");
    }

    #[test]
    fn decode_cdr_wire_with_alignment() {
        // CDR：封装头 4 字节 + float32(4) + int32[2](8) + string
        let mut b = vec![0x00, 0x01, 0x00, 0x00];
        b.extend(2.5f32.to_le_bytes());
        b.extend(11i32.to_le_bytes());
        b.extend(13i32.to_le_bytes());
        let s = b"world";
        b.extend((s.len() as u32).to_le_bytes());
        b.extend(s);
        let r = reg();
        let d = Decoder::new(&r);
        let v = d.decode("Simple", &b, Wire::Cdr).unwrap();
        assert_eq!(v["x"], 2.5);
        assert_eq!(v["pair"][0], 11);
        assert_eq!(v["pair"][1], 13);
        assert_eq!(v["label"], "world");
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn uint8_summary_checks_all_bytes_and_preserves_following_fields() {
        let r = TypeRegistry::from_sources([(
            "test_msgs/Frame".into(),
            "uint8[3] rgb\nuint8 kind\nuint8[] data\nuint32 stamp\nint8[3] delta\n".into(),
        )]);
        let full = Decoder::new(&r);
        let summary = Decoder::new(&r).with_uint8_array_prefix(2);
        for (wire, little) in [(Wire::Ros1, true), (Wire::Cdr, true), (Wire::Cdr, false)] {
            let encode = |n: u32| {
                if little {
                    n.to_le_bytes()
                } else {
                    n.to_be_bytes()
                }
            };
            for n in [0, 1, 2, 5] {
                let mut b = Vec::new();
                if wire == Wire::Cdr {
                    b.extend([0, little as u8, 0, 0]);
                }
                b.extend([255, 128, 1, 42]);
                b.extend(encode(n));
                b.extend((0..n).map(|i| 255 - i as u8));
                if wire == Wire::Cdr {
                    b.resize(b.len().next_multiple_of(4), 0);
                }
                b.extend(encode(123_456));
                b.extend([255, 0, 1]);
                let mut expected = full.decode("Frame", &b, wire).unwrap();
                assert_eq!(expected["rgb"], json!([255, 128, 1]));
                assert_eq!(expected["data"].as_array().unwrap().len(), n as usize);
                assert_eq!(expected["stamp"], 123_456);
                assert_eq!(expected["delta"], json!([-1, 0, 1]));
                for field in ["rgb", "data"] {
                    expected[field].as_array_mut().unwrap().truncate(2);
                }
                assert_eq!(summary.decode("Frame", &b, wire).unwrap(), expected);
                for cut in 0..b.len() {
                    assert!(summary.decode("Frame", &b[..cut], wire).is_err());
                }
            }
        }
    }

    #[test]
    fn truncated_returns_err_not_panic() {
        let r = reg();
        let d = Decoder::new(&r);
        let bytes = ros1_bytes();
        for cut in 0..bytes.len() {
            let _ = d.decode("Simple", &bytes[..cut], Wire::Ros1);
        }
    }

    #[test]
    fn unknown_type_err() {
        let r = reg();
        let d = Decoder::new(&r);
        assert!(d.decode("Nope", &[0u8; 8], Wire::Ros1).is_err());
    }

    #[test]
    fn nested_message() {
        let r = TypeRegistry::from_sources(vec![
            (
                "std_msgs/Header".into(),
                "uint32 seq\ntime stamp\nstring frame_id\n".into(),
            ),
            (
                "test_msgs/WithHeader".into(),
                "Header header\nfloat64 value\n".into(),
            ),
        ]);
        let d = Decoder::new(&r);
        let mut b = Vec::new();
        b.extend(5u32.to_le_bytes()); // seq
        b.extend(100u32.to_le_bytes()); // stamp.sec
        b.extend(200u32.to_le_bytes()); // stamp.nsec
        let f = b"map";
        b.extend((f.len() as u32).to_le_bytes());
        b.extend(f);
        b.extend(3.25f64.to_le_bytes());
        let v = d.decode("WithHeader", &b, Wire::Ros1).unwrap();
        assert_eq!(v["header"]["seq"], 5);
        assert_eq!(v["header"]["stamp"]["sec"], 100);
        assert_eq!(v["header"]["frame_id"], "map");
        assert_eq!(v["value"], 3.25);
    }
}

#[cfg(any(not(target_arch = "wasm32"), feature = "exact-wasm"))]
#[path = "decode_exact.rs"]
mod exact;
