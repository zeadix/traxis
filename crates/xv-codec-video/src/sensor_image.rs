//! sensor_msgs/Image（ROS 2 CDR / ROS 1）消息解析，产出与 foxglove.RawImage 相同的 `RawImage`——
//! 后面的像素格式映射与编码管线共用。
//!
//! 只认这一种消息的固定布局，不依赖消息定义：录制里通常只带本类型的 .msg 文本，
//! 没有 std_msgs/Header 的定义，通用解码器解不了。
//!
//! 布局：header（ROS 2：int32 sec + uint32 nanosec + string frame_id；ROS 1 在开头多一个 uint32 seq）、
//! uint32 width、uint32 height、string encoding、uint8 is_bigendian、uint32 step、uint8[] data。
//! CDR 按 4 字节对齐（相对 4 字节封装头之后算），ROS 1 紧凑排列。
//!
//! 同一个读取器也用来解 sensor_msgs/CompressedImage（header、string format、uint8[] data），
//! 见 `parse_sensor_compressed_image`。

use crate::rawimage::{RawImage, RawImageError};

/// 消息的线上编码。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wire {
    /// ROS 2：4 字节封装头 + 按对齐规则排列的字段
    Cdr,
    /// ROS 1：紧凑排列，一律小端
    Ros1,
}

/// 按 MCAP 的 message_encoding 判线上编码；认不出来时按字节嗅探 CDR 封装头。
pub fn wire_of(message_encoding: &str, msg: &[u8]) -> Option<Wire> {
    match message_encoding.to_ascii_lowercase().as_str() {
        "cdr" => Some(Wire::Cdr),
        "ros1" => Some(Wire::Ros1),
        _ => match msg.first_chunk::<4>() {
            Some([0, 1, 0, 0]) | Some([0, 1, 1, 0]) => Some(Wire::Cdr),
            _ => None,
        },
    }
}

/// schema 名是不是 sensor_msgs/Image（ROS 2 写作 `sensor_msgs/msg/Image`，ROS 1 写作 `sensor_msgs/Image`）。
pub fn is_sensor_image_schema(schema_name: &str) -> bool {
    let last = schema_name.rsplit('/').next().unwrap_or("");
    last == "Image" && (schema_name.contains("sensor_msgs") || schema_name.contains("foxglove"))
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
    /// 多字节整数按大端读（CDR 封装头声明大端时）
    big: bool,
    /// 对齐基准：CDR 是封装头之后的偏移，ROS 1 不对齐
    align_base: Option<usize>,
}

type Err = RawImageError;

impl<'a> Reader<'a> {
    fn cdr(buf: &'a [u8]) -> Result<Self, Err> {
        // 封装头：00 01 <00 小端 | 01 大端> 00
        match buf.first_chunk::<4>() {
            Some([0, 1, e, 0]) => Ok(Self {
                buf,
                pos: 4,
                big: *e == 1,
                align_base: Some(4),
            }),
            _ => Err(RawImageError::Truncated("CDR 封装头")),
        }
    }

    fn ros1(buf: &'a [u8]) -> Self {
        Self {
            buf,
            pos: 0,
            big: false,
            align_base: None,
        }
    }

    fn take(&mut self, n: usize, what: &'static str) -> Result<&'a [u8], Err> {
        let end = self
            .pos
            .checked_add(n)
            .filter(|e| *e <= self.buf.len())
            .ok_or(RawImageError::Truncated(what))?;
        let out = &self.buf[self.pos..end];
        self.pos = end;
        Ok(out)
    }

    fn u8(&mut self, what: &'static str) -> Result<u8, Err> {
        Ok(self.take(1, what)?[0])
    }

    fn u32(&mut self, what: &'static str) -> Result<u32, Err> {
        if let Some(base) = self.align_base {
            // 4 字节对齐，相对封装头之后算
            self.pos = base + ((self.pos - base + 3) & !3);
        }
        let b = self.take(4, what)?;
        Ok(if self.big {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        })
    }

    /// ROS 字符串：uint32 长度（含结尾的 NUL）+ 字节
    fn string(&mut self, what: &'static str) -> Result<String, Err> {
        let len = self.u32(what)? as usize;
        let bytes = self.take(len, what)?;
        Ok(String::from_utf8_lossy(bytes)
            .trim_end_matches('\0')
            .to_owned())
    }
}

/// 读掉 header，停在 width 之前。
fn skip_header(r: &mut Reader) -> Result<(), Err> {
    if r.align_base.is_none() {
        r.u32("header.seq")?; // ROS 1
    }
    r.u32("header.stamp.sec")?;
    r.u32("header.stamp.nanosec")?;
    r.string("header.frame_id")?;
    Ok(())
}

/// 解析 sensor_msgs/Image。
pub fn parse_sensor_image(msg: &[u8], wire: Wire) -> Result<RawImage, Err> {
    let mut r = match wire {
        Wire::Cdr => Reader::cdr(msg)?,
        Wire::Ros1 => Reader::ros1(msg),
    };
    skip_header(&mut r)?;
    let width = r.u32("width")?;
    let height = r.u32("height")?;
    let mut encoding = r.string("encoding")?;
    let big_endian = r.u8("is_bigendian")? != 0;
    let step = r.u32("step")?;
    let len = r.u32("data")? as usize;
    let data = r.take(len, "data")?.to_vec();
    if width == 0 || height == 0 {
        return Err(RawImageError::BadDimensions { width, height });
    }
    // mono16 的字节序跟消息走：大端数据要用 gray16be 喂 ffmpeg
    if big_endian && encoding == "mono16" {
        encoding = "mono16be".into();
    }
    let expected = step as usize * height as usize;
    if data.len() != expected {
        return Err(RawImageError::DataSizeMismatch {
            expected,
            found: data.len(),
        });
    }
    Ok(RawImage {
        width,
        height,
        encoding,
        step,
        data,
    })
}

/// sensor_msgs/CompressedImage 的负载：format（"jpeg" / "png"…，只是提示，实际按字节判）与图片字节。
pub struct CompressedImage {
    pub format: String,
    pub data: Vec<u8>,
}

/// 解析 sensor_msgs/CompressedImage。
pub fn parse_sensor_compressed_image(msg: &[u8], wire: Wire) -> Result<CompressedImage, Err> {
    let mut r = match wire {
        Wire::Cdr => Reader::cdr(msg)?,
        Wire::Ros1 => Reader::ros1(msg),
    };
    skip_header(&mut r)?;
    let format = r.string("format")?;
    let len = r.u32("data")? as usize;
    let data = r.take(len, "data")?.to_vec();
    Ok(CompressedImage { format, data })
}

/// 图片字节是不是 JPEG（FF D8 FF）或 PNG（89 50 4E 47）。
pub fn image_codec(bytes: &[u8]) -> Option<&'static str> {
    match bytes.first_chunk::<3>() {
        Some([0xff, 0xd8, 0xff]) => Some("mjpeg"),
        Some([0x89, 0x50, 0x4e]) => Some("png"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// CDR 的 uint32：先按 4 字节对齐（相对封装头之后算）
    fn put_u32(v: &mut Vec<u8>, x: u32) {
        while !(v.len() - 4).is_multiple_of(4) {
            v.push(0);
        }
        v.extend_from_slice(&x.to_le_bytes());
    }

    /// ROS 字符串：长度（含结尾 NUL）+ 字节
    fn put_string(v: &mut Vec<u8>, s: &str) {
        put_u32(v, s.len() as u32 + 1);
        v.extend_from_slice(s.as_bytes());
        v.push(0);
    }

    /// CDR 小端封装的 sensor_msgs/Image。frame_id 长度不同，width 前的填充也不同
    fn cdr_image(encoding: &str, width: u32, height: u32, frame_id: &str) -> Vec<u8> {
        let mut v = vec![0, 1, 0, 0];
        put_u32(&mut v, 1); // header.stamp.sec
        put_u32(&mut v, 2); // header.stamp.nanosec
        put_string(&mut v, frame_id);
        put_u32(&mut v, width);
        put_u32(&mut v, height);
        put_string(&mut v, encoding);
        v.push(0); // is_bigendian
        let step = width * 3;
        put_u32(&mut v, step);
        put_u32(&mut v, step * height);
        v.extend((0..step * height).map(|i| (i % 251) as u8));
        v
    }

    #[test]
    fn cdr_image_parses() {
        for frame_id in ["cam", "camera_front_left_long"] {
            let msg = cdr_image("rgb8", 4, 2, frame_id);
            let img = parse_sensor_image(&msg, Wire::Cdr).unwrap();
            assert_eq!((img.width, img.height, img.step), (4, 2, 12));
            assert_eq!(img.encoding, "rgb8");
            assert_eq!(img.data.len(), 24);
            assert_eq!(img.ffmpeg_pix_fmt(), Some("rgb24"));
        }
    }

    #[test]
    fn ros1_image_parses() {
        // ROS 1：seq + stamp + frame_id，紧凑排列（这里 frame_id 长度故意让 width 落在非 4 的倍数上）
        let mut v = Vec::new();
        v.extend_from_slice(&9u32.to_le_bytes());
        v.extend_from_slice(&1u32.to_le_bytes());
        v.extend_from_slice(&2u32.to_le_bytes());
        v.extend_from_slice(&2u32.to_le_bytes());
        v.extend_from_slice(b"c\0");
        v.extend_from_slice(&2u32.to_le_bytes());
        v.extend_from_slice(&2u32.to_le_bytes());
        v.extend_from_slice(&6u32.to_le_bytes());
        v.extend_from_slice(b"mono8\0");
        v.push(0); // is_bigendian
        v.extend_from_slice(&2u32.to_le_bytes()); // step
        v.extend_from_slice(&4u32.to_le_bytes());
        v.extend_from_slice(&[1, 2, 3, 4]);
        let img = parse_sensor_image(&v, Wire::Ros1).unwrap();
        assert_eq!((img.width, img.height), (2, 2));
        assert_eq!(img.encoding, "mono8");
        assert_eq!(img.data, vec![1, 2, 3, 4]);
        // CompressedImage：header 之后是 format 字符串和图片字节
        let mut c = Vec::new();
        c.extend_from_slice(&9u32.to_le_bytes());
        c.extend_from_slice(&1u32.to_le_bytes());
        c.extend_from_slice(&2u32.to_le_bytes());
        c.extend_from_slice(&2u32.to_le_bytes());
        c.extend_from_slice(b"c\0");
        c.extend_from_slice(&5u32.to_le_bytes());
        c.extend_from_slice(b"jpeg\0");
        c.extend_from_slice(&4u32.to_le_bytes());
        c.extend_from_slice(&[0xff, 0xd8, 0xff, 0xe0]);
        let img = parse_sensor_compressed_image(&c, Wire::Ros1).unwrap();
        assert_eq!(img.format, "jpeg");
        assert_eq!(image_codec(&img.data), Some("mjpeg"));
    }

    #[test]
    fn big_endian_mono16_and_truncation() {
        let mut msg = cdr_image("mono16", 2, 1, "c");
        // is_bigendian（指图片数据的字节序）在 encoding "mono16\0" 之后：置位后按大端数据读
        let at = msg.windows(7).position(|w| w == b"mono16\0").unwrap() + 7;
        msg[at] = 1;
        let img = parse_sensor_image(&msg, Wire::Cdr).unwrap();
        assert_eq!(img.encoding, "mono16be");
        assert_eq!(img.ffmpeg_pix_fmt(), Some("gray16be"));
        // 截断、坏封装头：报错，不崩
        assert!(parse_sensor_image(&msg[..msg.len() - 3], Wire::Cdr).is_err());
        assert!(parse_sensor_image(&[0, 1], Wire::Cdr).is_err());
        assert!(parse_sensor_image(&[1, 2, 3, 4, 0, 0], Wire::Cdr).is_err());
    }

    #[test]
    fn wire_and_codec_detection() {
        assert_eq!(wire_of("cdr", &[0; 8]), Some(Wire::Cdr));
        assert_eq!(wire_of("ros1", &[0; 8]), Some(Wire::Ros1));
        assert_eq!(wire_of("", &[0, 1, 0, 0, 0]), Some(Wire::Cdr));
        assert_eq!(wire_of("", &[9, 9, 9]), None);
        assert_eq!(image_codec(&[0xff, 0xd8, 0xff, 0xe0]), Some("mjpeg"));
        assert_eq!(image_codec(&[0x89, 0x50, 0x4e, 0x47]), Some("png"));
        assert_eq!(image_codec(b"nope"), None);
        assert!(is_sensor_image_schema("sensor_msgs/msg/Image"));
        assert!(is_sensor_image_schema("sensor_msgs/Image"));
        assert!(!is_sensor_image_schema("sensor_msgs/msg/CompressedImage"));
    }
}
