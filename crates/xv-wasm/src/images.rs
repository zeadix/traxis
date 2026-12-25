//! foxglove.CompressedImage（protobuf wire）解析：无 schema 编译，按字段号扫描。
//! 字段：1 timestamp、2 data（压缩图字节）、3 format（"jpeg"/"png"…）、4 frame_id。
//! 复用 pointcloud::pb_scan 的 wire 扫描器。

use crate::pointcloud::{pb_scan, PbVal};

#[derive(Clone, Debug, PartialEq)]
pub struct CompressedImage {
    pub frame_id: String,
    pub format: String,
    pub data: Vec<u8>,
}

pub fn parse_compressed_image(buf: &[u8]) -> Result<CompressedImage, String> {
    let mut out = CompressedImage {
        frame_id: String::new(),
        format: String::new(),
        data: Vec::new(),
    };
    for (fnum, val) in pb_scan(buf) {
        match fnum {
            2 => out.data = val.as_bytes().to_vec(),
            3 => out.format = String::from_utf8_lossy(val.as_bytes()).into_owned(),
            4 => out.frame_id = String::from_utf8_lossy(val.as_bytes()).into_owned(),
            _ => {}
        }
    }
    if out.data.is_empty() {
        return Err("CompressedImage 无图像数据".into());
    }
    Ok(out)
}

pub fn parse_raw_image<'a>(
    buf: &[u8],
    storage: &'a mut Vec<u8>,
) -> Result<crate::image_ros::RosImage<'a>, String> {
    let (mut frame_id, mut encoding) = (String::new(), String::new());
    let (mut width, mut height, mut step) = (0, 0, 0);
    let mut pixels = None;
    // Match xv-codec-video: field 2 is width in older recordings and
    // frame_id in the current layout. Wire order is not significant.
    let fields = pb_scan(buf);
    let legacy = fields
        .iter()
        .any(|(field, val)| *field == 2 && matches!(val, PbVal::Fixed32(_) | PbVal::Varint(_)));
    for (field, value) in fields {
        let number = || match value {
            PbVal::Fixed32(bytes) => Ok(u32::from_le_bytes(bytes)),
            PbVal::Varint(v) => u32::try_from(v).map_err(|_| "RawImage integer overflow"),
            _ => Err("Invalid RawImage integer"),
        };
        match (legacy, field) {
            (true, 7) | (false, 2) => {
                frame_id = String::from_utf8_lossy(value.as_bytes()).into_owned()
            }
            (true, 2) | (false, 3) => width = number()?,
            (true, 3) | (false, 4) => height = number()?,
            (true, 4) | (false, 5) => {
                encoding = String::from_utf8_lossy(value.as_bytes()).into_owned()
            }
            (true, 5) | (false, 6) => step = number()?,
            (true, 6) | (false, 7) => {
                if let PbVal::Bytes(bytes) = value {
                    pixels = Some(bytes);
                }
            }
            _ => {}
        }
    }
    *storage = pixels.ok_or("Missing RawImage data")?;
    Ok(crate::image_ros::RosImage::Raw {
        frame_id,
        width,
        height,
        encoding,
        is_bigendian: false,
        step,
        data: storage,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn varint(v: u64) -> Vec<u8> {
        let mut out = Vec::new();
        let mut v = v;
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
        out
    }
    fn tag_bytes(fnum: u32, b: &[u8]) -> Vec<u8> {
        let mut out = varint(((fnum << 3) | 2) as u64);
        out.extend(varint(b.len() as u64));
        out.extend_from_slice(b);
        out
    }

    #[test]
    fn raw_image_wire_layouts_match() {
        let legacy = [
            tag_bytes(6, &[128, 16, 128, 235]),
            vec![21, 2, 0, 0, 0, 29, 1, 0, 0, 0, 45, 4, 0, 0, 0],
            tag_bytes(4, b"uyvy"),
            tag_bytes(7, b"camera"),
        ]
        .concat();
        let current = [
            vec![24, 2, 32, 1, 48, 4],
            tag_bytes(5, b"uyvy"),
            tag_bytes(2, b"camera"),
            tag_bytes(7, &[128, 16, 128, 235]),
        ]
        .concat();
        for msg in [legacy, current] {
            let mut storage = Vec::new();
            let image = parse_raw_image(&msg, &mut storage).unwrap();
            assert!(matches!(image, crate::image_ros::RosImage::Raw {
                width:2, height:1, step:4, encoding, frame_id, data, ..
            } if encoding == "uyvy" && frame_id == "camera" && data == [128,16,128,235]));
        }
        assert!(parse_raw_image(&[21, 0, 0], &mut Vec::new()).is_err());
    }

    #[test]
    fn compressed_image_roundtrip() {
        let mut msg = Vec::new();
        // timestamp 子消息（字段 1，内容无所谓）
        msg.extend(tag_bytes(1, &[0x08, 0x2a]));
        msg.extend(tag_bytes(2, &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
        msg.extend(tag_bytes(3, b"jpeg"));
        msg.extend(tag_bytes(4, b"bev"));
        let img = parse_compressed_image(&msg).unwrap();
        assert_eq!(img.format, "jpeg");
        assert_eq!(img.frame_id, "bev");
        assert_eq!(img.data, vec![0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    }

    #[test]
    fn empty_data_is_error() {
        let msg = tag_bytes(3, b"png");
        assert!(parse_compressed_image(&msg).is_err());
    }
}
