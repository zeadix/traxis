//! 无符号 LEB128 varint 与 zigzag 编解码（规范 §2.4）。

/// 编码无符号 varint，追加到 buf。
pub fn write_uvarint(buf: &mut Vec<u8>, mut v: u64) {
    loop {
        let mut b = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            b |= 0x80;
        }
        buf.push(b);
        if v == 0 {
            break;
        }
    }
}

/// varint 编码后的字节数（0 -> 1）。
pub fn uvarint_len(v: u64) -> usize {
    let bits = 64 - v.leading_zeros() as usize;
    bits.div_ceil(7).max(1)
}

/// 从 buf[*pos] 起读取无符号 varint，推进 pos。
pub fn read_uvarint(buf: &[u8], pos: &mut usize) -> Result<u64, VarintError> {
    let mut result: u64 = 0;
    let mut shift = 0u32;
    loop {
        let b = *buf.get(*pos).ok_or(VarintError::Eof)?;
        *pos += 1;
        if shift > 63 || (shift == 63 && (b & 0xfe) != 0) {
            return Err(VarintError::TooLong);
        }
        result |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            return Ok(result);
        }
        shift += 7;
    }
}

pub fn zigzag_encode(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

pub fn zigzag_decode(v: u64) -> i64 {
    ((v >> 1) as i64) ^ -((v & 1) as i64)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VarintError {
    Eof,
    TooLong,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        for v in [0u64, 1, 127, 128, 300, u32::MAX as u64, 1 << 40, u64::MAX] {
            let mut buf = Vec::new();
            write_uvarint(&mut buf, v);
            assert_eq!(buf.len(), uvarint_len(v));
            let mut pos = 0;
            assert_eq!(read_uvarint(&buf, &mut pos).unwrap(), v);
            assert_eq!(pos, buf.len());
        }
    }

    #[test]
    fn zigzag() {
        for v in [0i64, -1, 1, -2, 2, i64::MIN, i64::MAX] {
            assert_eq!(zigzag_decode(zigzag_encode(v)), v);
        }
    }

    #[test]
    fn truncated_errors() {
        let mut buf = Vec::new();
        write_uvarint(&mut buf, 0x4000);
        for cut in 0..buf.len() {
            let mut pos = 0;
            assert!(read_uvarint(&buf[..cut], &mut pos).is_err());
        }
    }
}
