//! 极简 protobuf wire 扫描器：按字段号提取值，无需 schema 编译。
//! 仅覆盖 wire type 0（varint）/1（fixed64）/2（length-delimited）/5（fixed32），
//! 这是 foxglove.RawImage 等消息实际使用的全部类型。

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PbValue {
    Varint(u64),
    Fixed64(u64),
    Fixed32(u32),
    Bytes(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PbError {
    UnexpectedEof,
    UnsupportedWireType(u8),
}

impl std::fmt::Display for PbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnexpectedEof => write!(f, "protobuf: unexpected end of input"),
            Self::UnsupportedWireType(w) => write!(f, "protobuf: unsupported wire type {w}"),
        }
    }
}

/// 提取指定字段号的全部值（protobuf 允许字段重复出现）。
pub fn fields(buf: &[u8], want: u32) -> Result<Vec<PbValue>, PbError> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < buf.len() {
        let key = read_varint(buf, &mut pos)?;
        let fnum = (key >> 3) as u32;
        let wt = (key & 7) as u8;
        // 跳过未知字段仍需正确推进
        let value = match wt {
            0 => PbValue::Varint(read_varint(buf, &mut pos)?),
            1 => {
                let b = take(buf, &mut pos, 8)?;
                PbValue::Fixed64(u64::from_le_bytes(b.try_into().unwrap()))
            }
            2 => {
                let len = read_varint(buf, &mut pos)? as usize;
                let b = take(buf, &mut pos, len)?;
                PbValue::Bytes(b.to_vec())
            }
            5 => {
                let b = take(buf, &mut pos, 4)?;
                PbValue::Fixed32(u32::from_le_bytes(b.try_into().unwrap()))
            }
            other => return Err(PbError::UnsupportedWireType(other)),
        };
        if fnum == want {
            out.push(value);
        }
    }
    Ok(out)
}

/// 便捷：单值 varint 字段。
pub fn varint(buf: &[u8], field: u32) -> Result<Option<u64>, PbError> {
    Ok(fields(buf, field)?.into_iter().find_map(|v| match v {
        PbValue::Varint(x) => Some(x),
        _ => None,
    }))
}

/// 便捷：单值 fixed32 字段（protobuf 里 uint32 字段可能是 fixed32 或 varint，两者都接受）。
pub fn u32_field(buf: &[u8], field: u32) -> Result<Option<u32>, PbError> {
    for v in fields(buf, field)? {
        match v {
            PbValue::Fixed32(x) => return Ok(Some(x)),
            PbValue::Varint(x) => return Ok(Some(x as u32)),
            _ => {}
        }
    }
    Ok(None)
}

/// 便捷：单值字符串字段。
pub fn string(buf: &[u8], field: u32) -> Result<Option<String>, PbError> {
    for v in fields(buf, field)? {
        if let PbValue::Bytes(b) = v {
            return Ok(Some(String::from_utf8_lossy(&b).into_owned()));
        }
    }
    Ok(None)
}

/// 便捷：单值 bytes 字段。
pub fn bytes(buf: &[u8], field: u32) -> Result<Option<Vec<u8>>, PbError> {
    for v in fields(buf, field)? {
        if let PbValue::Bytes(b) = v {
            return Ok(Some(b));
        }
    }
    Ok(None)
}

fn read_varint(buf: &[u8], pos: &mut usize) -> Result<u64, PbError> {
    let mut v: u64 = 0;
    let mut shift = 0u32;
    loop {
        let b = *buf.get(*pos).ok_or(PbError::UnexpectedEof)?;
        *pos += 1;
        if shift > 63 {
            return Err(PbError::UnexpectedEof);
        }
        v |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            return Ok(v);
        }
        shift += 7;
    }
}

fn take<'a>(buf: &'a [u8], pos: &mut usize, n: usize) -> Result<&'a [u8], PbError> {
    let end = pos
        .checked_add(n)
        .filter(|&e| e <= buf.len())
        .ok_or(PbError::UnexpectedEof)?;
    let s = &buf[*pos..end];
    *pos = end;
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造 foxglove.RawImage 形状的消息（field 2/3 fixed32，4 str，6 bytes）。
    fn sample() -> Vec<u8> {
        let mut out = Vec::new();
        // field 2 fixed32 (wt=5): key = 2<<3|5 = 21
        out.push(21);
        out.extend_from_slice(&832u32.to_le_bytes());
        // field 3 fixed32: key = 29
        out.push(29);
        out.extend_from_slice(&640u32.to_le_bytes());
        // field 4 string (wt=2): key = 34
        out.push(34);
        out.push(4); // varint 长度
        out.extend_from_slice(b"uyvy");
        // field 5 fixed32: key = 45
        out.push(45);
        out.extend_from_slice(&1664u32.to_le_bytes());
        // field 6 bytes: key = 50
        out.push(50);
        out.push(5); // varint 长度
        out.extend_from_slice(&[1, 2, 3, 4, 5]);
        // field 9 varint（wt=0）：key = 9<<3|0 = 72
        out.push(72);
        out.push(0x96); // varint 150 低字节（高位续传）
        out.push(0x01); // 高字节
        out
    }

    #[test]
    fn parses_rawimage_shape() {
        let buf = sample();
        assert_eq!(u32_field(&buf, 2).unwrap(), Some(832));
        assert_eq!(u32_field(&buf, 3).unwrap(), Some(640));
        assert_eq!(string(&buf, 4).unwrap().as_deref(), Some("uyvy"));
        assert_eq!(u32_field(&buf, 5).unwrap(), Some(1664));
        assert_eq!(bytes(&buf, 6).unwrap(), Some(vec![1, 2, 3, 4, 5]));
        assert_eq!(varint(&buf, 9).unwrap(), Some(150));
        assert_eq!(u32_field(&buf, 99).unwrap(), None);
    }

    #[test]
    fn truncated_never_panics() {
        let buf = sample();
        for cut in 0..buf.len() {
            let _ = fields(&buf[..cut], 2);
            let _ = u32_field(&buf[..cut], 2);
        }
    }
}
