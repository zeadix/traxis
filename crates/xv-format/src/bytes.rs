//! 定长字段读写：小端整数、长度前缀字符串。
//! 读取端在分配前校验长度不超过剩余输入，杜绝恶意/损坏长度导致的超大分配。

use crate::error::{FormatError, Result};
use std::str;

pub fn put_u16(buf: &mut Vec<u8>, v: u16) {
    buf.extend_from_slice(&v.to_le_bytes());
}

pub fn put_u32(buf: &mut Vec<u8>, v: u32) {
    buf.extend_from_slice(&v.to_le_bytes());
}

pub fn put_u64(buf: &mut Vec<u8>, v: u64) {
    buf.extend_from_slice(&v.to_le_bytes());
}

pub fn put_str(buf: &mut Vec<u8>, s: &str) {
    put_u32(buf, s.len() as u32);
    buf.extend_from_slice(s.as_bytes());
}

/// 顺序读取器：所有定长读取越界即返回 `UnexpectedEof`。
pub struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    pub fn position(&self) -> usize {
        self.pos
    }

    pub fn remaining(&self) -> usize {
        self.buf.len() - self.pos
    }

    pub fn u8(&mut self) -> Result<u8> {
        let b = *self.buf.get(self.pos).ok_or(FormatError::UnexpectedEof)?;
        self.pos += 1;
        Ok(b)
    }

    pub fn u16(&mut self) -> Result<u16> {
        let b = self.bytes(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    pub fn u32(&mut self) -> Result<u32> {
        let b = self.bytes(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    pub fn u64(&mut self) -> Result<u64> {
        let b = self.bytes(8)?;
        Ok(u64::from_le_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    pub fn bytes(&mut self, n: usize) -> Result<&'a [u8]> {
        if self.remaining() < n {
            return Err(FormatError::UnexpectedEof);
        }
        let s = &self.buf[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }

    /// 读取 u32 长度前缀的字节串（先校验长度 <= 剩余输入再借用）。
    pub fn len_prefixed_bytes(&mut self) -> Result<&'a [u8]> {
        let n = self.u32()? as usize;
        self.bytes(n)
    }

    pub fn str(&mut self) -> Result<String> {
        let b = self.len_prefixed_bytes()?;
        str::from_utf8(b)
            .map(|s| s.to_string())
            .map_err(|_| FormatError::InconsistentIndex("invalid utf-8 in string".into()))
    }

    /// 读取无符号 varint。
    pub fn uvarint(&mut self) -> Result<u64> {
        crate::varint::read_uvarint(self.buf, &mut self.pos).map_err(|_| FormatError::UnexpectedEof)
    }

    /// 读取 zigzag varint（有符号）。
    pub fn zigzag(&mut self) -> Result<i64> {
        Ok(crate::varint::zigzag_decode(self.uvarint()?))
    }
}
