//! 视频转码测试用的相机消息：一条 foxglove.RawImage、一帧 yuv420p。
//! 只给要相机的测试挂（video.rs、ffmpeg_missing.rs）——挂在共用的 mcap_writer 上，
//! 别的测试用不到就成了死代码。

/// 构造 foxglove.RawImage protobuf 消息（field 2/3 fixed32 宽高，4 编码，5 step，6 data）。
pub fn rawimage_msg(width: u32, height: u32, encoding: &str, data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    out.push(21); // field 2 fixed32
    out.extend_from_slice(&width.to_le_bytes());
    out.push(29); // field 3 fixed32
    out.extend_from_slice(&height.to_le_bytes());
    out.push(34); // field 4 string
    out.push(encoding.len() as u8);
    out.extend_from_slice(encoding.as_bytes());
    out.push(45); // field 5 fixed32
    let step = if encoding == "yuv420p" {
        width * 3 / 2
    } else {
        width * 2
    };
    out.extend_from_slice(&step.to_le_bytes());
    out.push(50); // field 6 bytes
                  // varint 长度
    let mut v = data.len() as u64;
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
    out.extend_from_slice(data);
    out
}

/// yuv420p 测试帧（渐变 + 移动方块，有真实运动）。
pub fn yuv420_frame(index: usize, width: u32, height: u32) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let mut frame = vec![0u8; w * h * 3 / 2];
    for y in 0..h {
        for x in 0..w {
            frame[y * w + x] = ((x + y + index * 5) % 256) as u8;
        }
    }
    let bx = (index * 3) % (w / 2).max(1);
    let by = (index * 2) % (h / 2).max(1);
    for y in 0..h {
        for x in 0..w {
            if x >= bx && x < bx + 12 && y >= by && y < by + 12 {
                frame[y * w + x] = 255 - frame[y * w + x];
            }
        }
    }
    frame[w * h..].fill(128);
    frame
}
