//! 错误类型：任意字节输入下解码只会返回 Err，绝不 panic（模糊测试保证）。

use std::fmt;

#[derive(Debug)]
pub enum FormatError {
    UnexpectedEof,
    InvalidMagic,
    UnsupportedVersion(u16),
    BadHeaderLength {
        expected: u16,
        found: u16,
    },
    InvalidCompressionCode(u8),
    InvalidTrackKind(u8),
    HeaderCrcMismatch {
        expected: u32,
        found: u32,
    },
    PayloadCrcMismatch {
        expected: u32,
        found: u32,
    },
    LengthMismatch {
        expected: u64,
        found: u64,
    },
    /// 索引内部不一致（计数/范围/顺序冲突）。
    InconsistentIndex(String),
    /// 块结构不一致（cell 表/二级索引/负载边界冲突）。
    InconsistentBlock(String),
    MessageTooLarge(usize),
    Io(std::io::Error),
}

impl fmt::Display for FormatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnexpectedEof => write!(f, "unexpected end of input"),
            Self::InvalidMagic => write!(f, "invalid magic bytes"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported format version {v}"),
            Self::BadHeaderLength { expected, found } => {
                write!(f, "bad header length: expected {expected}, found {found}")
            }
            Self::InvalidCompressionCode(c) => write!(f, "invalid compression code {c}"),
            Self::InvalidTrackKind(k) => write!(f, "invalid track kind {k}"),
            Self::HeaderCrcMismatch { expected, found } => {
                write!(
                    f,
                    "header crc mismatch: expected {expected:#x}, found {found:#x}"
                )
            }
            Self::PayloadCrcMismatch { expected, found } => {
                write!(
                    f,
                    "payload crc mismatch: expected {expected:#x}, found {found:#x}"
                )
            }
            Self::LengthMismatch { expected, found } => {
                write!(f, "length mismatch: expected {expected}, found {found}")
            }
            Self::InconsistentIndex(msg) => write!(f, "inconsistent index: {msg}"),
            Self::InconsistentBlock(msg) => write!(f, "inconsistent block: {msg}"),
            Self::MessageTooLarge(n) => write!(f, "message data too large: {n} bytes"),
            Self::Io(e) => write!(f, "io error: {e}"),
        }
    }
}

impl std::error::Error for FormatError {}

impl From<std::io::Error> for FormatError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

pub type Result<T> = std::result::Result<T, FormatError>;
