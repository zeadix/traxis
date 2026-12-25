//! foxglove.RawImage 消息解析。认两种字段布局，按第 2 个字段的线上类型区分：
//! - 标准布局（foxglove 的 schema）：1 timestamp / 2 frame_id / 3 width / 4 height /
//!   5 encoding / 6 step / 7 data；
//! - 早期一种写法（字段号整体错一位）：1 timestamp / 2 width / 3 height / 4 encoding /
//!   5 step / 6 data / 7 frame_id。
//!
//! 标准布局的第 2 个字段是字符串（长度前缀），早期布局里是数值；第 2 个字段根本没有的，只可能是标准布局。

use crate::pb::{self, PbError};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawImage {
    pub width: u32,
    pub height: u32,
    /// 像素编码，如 "uyvy"、"rgb8"、"mono8"、"yuv420p"。
    pub encoding: String,
    pub step: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum RawImageError {
    Pb(PbError),
    MissingField(&'static str),
    BadDimensions {
        width: u32,
        height: u32,
    },
    DataSizeMismatch {
        expected: usize,
        found: usize,
    },
    UnsupportedEncoding(String),
    /// 数据不够读（截断 / 不是这种消息）：带字段名。
    Truncated(&'static str),
}

impl std::fmt::Display for RawImageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Pb(e) => write!(f, "rawimage protobuf: {e}"),
            Self::MissingField(name) => write!(f, "rawimage: missing field {name}"),
            Self::BadDimensions { width, height } => {
                write!(f, "rawimage: bad dimensions {width}x{height}")
            }
            Self::DataSizeMismatch { expected, found } => {
                write!(f, "rawimage: data size {found} != expected {expected}")
            }
            Self::UnsupportedEncoding(e) => write!(f, "rawimage: unsupported encoding {e:?}"),
            Self::Truncated(what) => write!(f, "image: 数据不够读（{what}）"),
        }
    }
}

impl RawImage {
    /// 解析消息负载（protobuf wire 格式）。两种字段布局见模块注释。
    pub fn parse(msg: &[u8]) -> Result<Self, RawImageError> {
        // 第 2 个字段是数值 → 早期布局；否则按标准布局读
        let legacy = pb::u32_field(msg, 2).map_err(RawImageError::Pb)?.is_some();
        let (width_at, encoding_at, step_at, data_at) =
            if legacy { (2, 4, 5, 6) } else { (3, 5, 6, 7) };
        let width = pb::u32_field(msg, width_at)
            .map_err(RawImageError::Pb)?
            .ok_or(RawImageError::MissingField("width"))?;
        let height = pb::u32_field(msg, width_at + 1)
            .map_err(RawImageError::Pb)?
            .ok_or(RawImageError::MissingField("height"))?;
        let encoding = pb::string(msg, encoding_at)
            .map_err(RawImageError::Pb)?
            .ok_or(RawImageError::MissingField("encoding"))?;
        let step = pb::u32_field(msg, step_at)
            .map_err(RawImageError::Pb)?
            .unwrap_or(0);
        let data = pb::bytes(msg, data_at)
            .map_err(RawImageError::Pb)?
            .ok_or(RawImageError::MissingField("data"))?;
        if width == 0 || height == 0 {
            return Err(RawImageError::BadDimensions { width, height });
        }
        // step 缺省时按编码推断行字节数
        let step = if step == 0 {
            row_bytes(&encoding, width)
                .ok_or_else(|| RawImageError::UnsupportedEncoding(encoding.clone()))?
        } else {
            step
        };
        let expected = step as usize * height as usize;
        if data.len() != expected {
            return Err(RawImageError::DataSizeMismatch {
                expected,
                found: data.len(),
            });
        }
        Ok(Self {
            width,
            height,
            encoding,
            step,
            data,
        })
    }

    /// ffmpeg rawvideo 输入参数：pixel_format 名。
    /// 支持集以 ffmpeg pix_fmt 命名为准；未知编码由调用方走非视频路径。
    pub fn ffmpeg_pix_fmt(&self) -> Option<&'static str> {
        Some(match self.encoding.as_str() {
            "uyvy" | "uyvy422" => "uyvy422",
            "yuv420p" | "yuv420" => "yuv420p",
            "nv12" => "nv12",
            "rgb8" | "rgb" => "rgb24",
            "rgba8" | "rgba" => "rgba",
            "bgr8" | "bgr" => "bgr24",
            "bgra8" | "bgra" => "bgra",
            "mono8" | "mono" | "8UC1" | "gray" => "gray",
            "mono16" | "16UC1" => "gray16le",
            "mono16be" => "gray16be",
            _ => return None,
        })
    }
}

fn row_bytes(encoding: &str, width: u32) -> Option<u32> {
    Some(match encoding {
        "uyvy" | "uyvy422" | "yuv422" => width * 2,
        "yuv420p" | "yuv420" => width * 3 / 2,
        "nv12" => width * 3 / 2,
        "rgb8" | "rgb" | "bgr8" | "bgr" => width * 3,
        "rgba8" | "rgba" | "bgra8" | "bgra" => width * 4,
        "mono8" | "mono" | "8UC1" | "gray" => width,
        "mono16" | "16UC1" | "mono16be" => width * 2,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put_varint(out: &mut Vec<u8>, mut v: u64) {
        loop {
            let mut b = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                b |= 0x80;
            }
            out.push(b);
            if v == 0 {
                break;
            }
        }
    }

    fn build(width: u32, height: u32, encoding: &str, step: u32, data_len: usize) -> Vec<u8> {
        let mut out = Vec::new();
        out.push(21); // field 2 fixed32
        out.extend_from_slice(&width.to_le_bytes());
        out.push(29); // field 3 fixed32
        out.extend_from_slice(&height.to_le_bytes());
        out.push(34); // field 4 string（varint 长度）
        put_varint(&mut out, encoding.len() as u64);
        out.extend_from_slice(encoding.as_bytes());
        if step > 0 {
            out.push(45); // field 5 fixed32
            out.extend_from_slice(&step.to_le_bytes());
        }
        out.push(50); // field 6 bytes（varint 长度）
        put_varint(&mut out, data_len as u64);
        out.extend_from_slice(&vec![0xAB; data_len]);
        out
    }

    /// 标准的 foxglove.RawImage：1 timestamp（子消息）/ 2 frame_id / 3 width / 4 height / 5 encoding / 6 step / 7 data
    fn build_standard(
        frame_id: &str,
        width: u32,
        height: u32,
        encoding: &str,
        step: u32,
        data_len: usize,
    ) -> Vec<u8> {
        let mut out = Vec::new();
        out.push(0x0a); // field 1 bytes（Time 子消息）
        put_varint(&mut out, 0);
        if !frame_id.is_empty() {
            out.push(0x12); // field 2 string
            put_varint(&mut out, frame_id.len() as u64);
            out.extend_from_slice(frame_id.as_bytes());
        }
        out.push(0x18); // field 3 varint
        put_varint(&mut out, width as u64);
        out.push(0x20); // field 4 varint
        put_varint(&mut out, height as u64);
        out.push(0x2a); // field 5 string
        put_varint(&mut out, encoding.len() as u64);
        out.extend_from_slice(encoding.as_bytes());
        if step > 0 {
            out.push(0x30); // field 6 varint
            put_varint(&mut out, step as u64);
        }
        out.push(0x3a); // field 7 bytes
        put_varint(&mut out, data_len as u64);
        out.extend_from_slice(&vec![0xCD; data_len]);
        out
    }

    #[test]
    fn parses_standard_foxglove_layout() {
        let msg = build_standard("camera_front", 640, 360, "yuv420p", 960, 640 * 360 * 3 / 2);
        let img = RawImage::parse(&msg).unwrap();
        assert_eq!((img.width, img.height), (640, 360));
        assert_eq!(img.encoding, "yuv420p");
        assert_eq!(img.step, 960);
        assert_eq!(img.data.len(), 640 * 360 * 3 / 2);
        assert_eq!(img.ffmpeg_pix_fmt(), Some("yuv420p"));
    }

    #[test]
    fn standard_layout_without_frame_id_and_step() {
        // proto3 里空字符串和 0 不上线：第 2 个字段整个没有，step 也靠推断
        let msg = build_standard("", 32, 16, "mono8", 0, 32 * 16);
        let img = RawImage::parse(&msg).unwrap();
        assert_eq!((img.width, img.height), (32, 16));
        assert_eq!(img.step, 32);
    }

    #[test]
    fn parses_uyvy() {
        // 832x640 uyvy：1064960 = 1664 * 640
        let msg = build(832, 640, "uyvy", 1664, 1_064_960);
        let img = RawImage::parse(&msg).unwrap();
        assert_eq!((img.width, img.height), (832, 640));
        assert_eq!(img.encoding, "uyvy");
        assert_eq!(img.data.len(), 1_064_960);
        assert_eq!(img.ffmpeg_pix_fmt(), Some("uyvy422"));
    }

    #[test]
    fn infers_step_when_missing() {
        let msg = build(64, 48, "mono8", 0, 64 * 48);
        let img = RawImage::parse(&msg).unwrap();
        assert_eq!(img.step, 64);
        assert_eq!(img.ffmpeg_pix_fmt(), Some("gray"));
    }

    #[test]
    fn rejects_size_mismatch() {
        let msg = build(832, 640, "uyvy", 1664, 100);
        assert!(matches!(
            RawImage::parse(&msg),
            Err(RawImageError::DataSizeMismatch { .. })
        ));
    }

    #[test]
    fn rejects_unknown_encoding() {
        // step=0 且编码未知 -> 推断失败
        let msg = build(8, 8, "somehdr", 0, 8);
        assert!(matches!(
            RawImage::parse(&msg),
            Err(RawImageError::UnsupportedEncoding(_))
        ));
    }

    #[test]
    fn truncated_never_panics() {
        let msg = build(832, 640, "uyvy", 1664, 1_064_960);
        for cut in 0..msg.len().min(200) {
            let _ = RawImage::parse(&msg[..cut]);
        }
    }
}
