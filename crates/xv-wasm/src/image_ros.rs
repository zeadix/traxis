//! sensor_msgs/Image 与 sensor_msgs/CompressedImage（ROS1 / ROS2 线格式）解析，
//! 以及把原始像素写成 BMP。
//!
//! 不走「解码成 JSON 值」的通用路径：一幅原始图像是几 MB 的 uint8[]，变成几百万个 JSON
//! 节点既慢又占内存。这里按 sensor_msgs 固定的字段布局直接在字节上读，像素是对消息缓冲的切片。
//!
//! 原始图像用 BMP 交给前端：不压缩，只有一个文件头加像素行，浏览器原生支持，
//! wasm 里不必引入图像编码库。

/// 字节读取器。ROS2（CDR）从 4 字节封装头之后开始、多字节字段对齐；ROS1 无封装头、不对齐。
struct MsgReader<'a> {
    buf: &'a [u8],
    pos: usize,
    aligned: bool,
    le: bool,
}

impl<'a> MsgReader<'a> {
    fn u8(&mut self) -> Result<u8, String> {
        let b = *self.buf.get(self.pos).ok_or("消息越界")?;
        self.pos += 1;
        Ok(b)
    }
    fn u32(&mut self) -> Result<u32, String> {
        if self.aligned {
            self.pos = (self.pos + 3) & !3;
        }
        let b = self.buf.get(self.pos..self.pos + 4).ok_or("消息越界")?;
        self.pos += 4;
        let a: [u8; 4] = b.try_into().unwrap();
        Ok(if self.le {
            u32::from_le_bytes(a)
        } else {
            u32::from_be_bytes(a)
        })
    }
    fn string(&mut self) -> Result<String, String> {
        let len = self.u32()? as usize;
        let b = self.bytes(len)?;
        // 结尾的 NUL 不算内容
        let s = b.strip_suffix(&[0u8]).unwrap_or(b);
        Ok(String::from_utf8_lossy(s).into_owned())
    }
    fn bytes(&mut self, len: usize) -> Result<&'a [u8], String> {
        let b = self.buf.get(self.pos..self.pos + len).ok_or("消息越界")?;
        self.pos += len;
        Ok(b)
    }
}

/// ROS 的两种线格式。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wire {
    /// ROS2：4 字节封装头，多字节字段对齐。
    Cdr,
    /// ROS1：无封装头，字段紧挨着排列，Header 里多一个 seq。
    Ros1,
}

/// 解析出来的一幅图像。像素借自消息缓冲。
#[derive(Debug, PartialEq)]
pub enum RosImage<'a> {
    /// sensor_msgs/Image：未压缩的像素。
    Raw {
        frame_id: String,
        width: u32,
        height: u32,
        /// 像素编码，如 "bgr8"、"mono8"、"16UC1"。
        encoding: String,
        /// 多字节像素是否大端。
        is_bigendian: bool,
        /// 一行占的字节数（不小于 width × 每像素字节数）。
        step: u32,
        data: &'a [u8],
    },
    /// sensor_msgs/CompressedImage：压缩图字节，原样交给浏览器解码。
    Compressed {
        frame_id: String,
        format: String,
        data: &'a [u8],
    },
}

/// 解析一条 sensor_msgs/Image；`is_compressed` 为真时按 sensor_msgs/CompressedImage 读。
pub fn parse_ros_image<'a>(
    buf: &'a [u8],
    wire: Wire,
    is_compressed: bool,
) -> Result<RosImage<'a>, String> {
    let mut r = match wire {
        Wire::Cdr => {
            if buf.len() < 4 {
                return Err("消息太短，不够 CDR 封装头".into());
            }
            // 封装头：[0]=0x00，[1]=0x01/0x03 小端、0x00/0x02 大端，[2..4] 保留
            MsgReader {
                buf,
                pos: 4,
                aligned: true,
                le: matches!(buf[1], 0x01 | 0x03),
            }
        }
        Wire::Ros1 => MsgReader {
            buf,
            pos: 0,
            aligned: false,
            le: true,
        },
    };
    // Header：ROS1 多一个 seq；之后是 stamp（sec、nanosec）与 frame_id
    if wire == Wire::Ros1 {
        r.u32()?;
    }
    let _sec = r.u32()?;
    let _nsec = r.u32()?;
    let frame_id = r.string()?;
    if is_compressed {
        let format = r.string()?;
        let len = r.u32()? as usize;
        return Ok(RosImage::Compressed {
            frame_id,
            format,
            data: r.bytes(len)?,
        });
    }
    let height = r.u32()?;
    let width = r.u32()?;
    let encoding = r.string()?;
    let is_bigendian = r.u8()? != 0;
    let step = r.u32()?;
    let len = r.u32()? as usize;
    Ok(RosImage::Raw {
        frame_id,
        width,
        height,
        encoding,
        is_bigendian,
        step,
        data: r.bytes(len)?,
    })
}

/// 像素编码对应的内存布局。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Layout {
    Uyvy,
    Gray8,
    Bgr24,
    Rgb24,
    Bgr32,
    Rgb32,
    /// 16 位无符号单通道。
    Scalar16u,
    /// 16 位有符号单通道。
    Scalar16i,
    /// 32 位浮点单通道（深度相机的深度常用米为单位）。
    Scalar32f,
}

impl Layout {
    fn of(encoding: &str) -> Option<Self> {
        Some(match encoding {
            "uyvy" | "uyvy422" => Layout::Uyvy,
            "mono8" | "8UC1" => Layout::Gray8,
            // 不带通道顺序的 8UC3 / 8UC4 按 OpenCV 的习惯当作 BGR / BGRA（数据多半来自 cv::Mat）
            "bgr8" | "8UC3" => Layout::Bgr24,
            "rgb8" => Layout::Rgb24,
            "bgra8" | "8UC4" => Layout::Bgr32,
            "rgba8" => Layout::Rgb32,
            "16UC1" | "mono16" => Layout::Scalar16u,
            "16SC1" => Layout::Scalar16i,
            "32FC1" => Layout::Scalar32f,
            _ => return None,
        })
    }

    fn bytes_per_pixel(self) -> usize {
        match self {
            Layout::Gray8 => 1,
            Layout::Bgr24 | Layout::Rgb24 => 3,
            Layout::Bgr32 | Layout::Rgb32 | Layout::Scalar32f => 4,
            Layout::Scalar16u | Layout::Scalar16i | Layout::Uyvy => 2,
        }
    }
}

/// 换算后的 8 位像素：灰度每像素 1 字节，BGR 每像素 3 字节，行与行之间没有填充。
#[derive(Debug, PartialEq)]
pub enum Pixels<'a> {
    Gray(PixelBuf<'a>),
    Bgr(PixelBuf<'a>),
}

/// 像素的内存布局已经正确时借用源数据，否则另建一份。
#[derive(Debug, PartialEq)]
pub enum PixelBuf<'a> {
    Borrowed(&'a [u8]),
    Owned(Vec<u8>),
}

impl<'a> std::ops::Deref for PixelBuf<'a> {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        match self {
            PixelBuf::Borrowed(b) => b,
            PixelBuf::Owned(v) => v,
        }
    }
}

/// 把原始像素按编码换成 8 位灰度或 BGR。
/// 16 位、浮点的单通道图按本帧的最小值、最大值拉伸到 0–255（非有限值记为 0，不参与统计）。
pub fn pixels_of<'a>(
    width: u32,
    height: u32,
    encoding: &str,
    big_endian: bool,
    step: u32,
    data: &'a [u8],
) -> Result<Pixels<'a>, String> {
    let (w, h) = (width as usize, height as usize);
    if w == 0 || h == 0 {
        return Err("图像的宽或高为 0".into());
    }
    if w.checked_mul(h).is_none_or(|n| n > 32 * 1024 * 1024) {
        return Err("Image exceeds 32 megapixels".into());
    }
    // Limited-range BT.601, in BMP channel order.
    let bgr = |luma: u8, u: u8, v: u8| {
        let clamp = |v: i32| ((v + 128) >> 8).clamp(0, 255) as u8;
        let y = 298 * (luma as i32 - 16);
        let u = u as i32 - 128;
        let v = v as i32 - 128;
        [
            clamp(y + 516 * u),
            clamp(y - 100 * u - 208 * v),
            clamp(y + 409 * v),
        ]
    };
    // Planar I420 with tightly packed Y, U and V planes.
    if encoding == "yuv420p" || encoding == "i420" {
        let n = w * h;
        if (w | h) & 1 != 0 || data.len() != n + n / 2 || ![w, w * 3 / 2].contains(&(step as usize))
        {
            return Err("Invalid I420 layout".into());
        }
        let mut out = Vec::with_capacity(n * 3);
        for (i, &luma) in data[..n].iter().enumerate() {
            let uv = n + i / w / 2 * (w / 2) + (i % w) / 2;
            out.extend(bgr(luma, data[uv], data[uv + n / 4]));
        }
        return Ok(Pixels::Bgr(PixelBuf::Owned(out)));
    }
    let layout = Layout::of(encoding).ok_or_else(|| format!("不支持的像素编码：{encoding}"))?;
    let row = w * layout.bytes_per_pixel();
    let stride = step as usize;
    if stride < row {
        return Err(format!("step（{step}）小于一行像素所需的 {row} 字节"));
    }
    // 最后一行到 row 为止即可，不必补满 step
    let needed = stride
        .checked_mul(h - 1)
        .and_then(|n| n.checked_add(row))
        .ok_or("图像尺寸溢出")?;
    if data.len() < needed {
        return Err(format!(
            "像素数据不够：需要 {needed} 字节，实际 {}",
            data.len()
        ));
    }

    // 行末有填充时先把各行首尾相接；没有填充就直接借用整块
    let tight: PixelBuf<'a> = if stride == row {
        PixelBuf::Borrowed(&data[..row * h])
    } else {
        let mut v = Vec::with_capacity(row * h);
        for y in 0..h {
            v.extend_from_slice(&data[y * stride..y * stride + row]);
        }
        PixelBuf::Owned(v)
    };

    Ok(match layout {
        Layout::Uyvy => {
            if !w.is_multiple_of(2) {
                return Err("Invalid UYVY width".into());
            }
            let mut out = vec![0; w * h * 3];
            for (src, dst) in tight
                .as_chunks::<4>()
                .0
                .iter()
                .zip(out.as_chunks_mut::<6>().0)
            {
                dst[..3].copy_from_slice(&bgr(src[1], src[0], src[2]));
                dst[3..].copy_from_slice(&bgr(src[3], src[0], src[2]));
            }
            Pixels::Bgr(PixelBuf::Owned(out))
        }
        Layout::Gray8 => Pixels::Gray(tight),
        Layout::Bgr24 => Pixels::Bgr(tight),
        Layout::Rgb24 => Pixels::Bgr(PixelBuf::Owned(swap_red_blue(&tight, 3))),
        Layout::Bgr32 => Pixels::Bgr(PixelBuf::Owned(drop_alpha(&tight))),
        Layout::Rgb32 => Pixels::Bgr(PixelBuf::Owned(drop_alpha(&swap_red_blue(&tight, 4)))),
        Layout::Scalar16u => Pixels::Gray(PixelBuf::Owned(stretch(&tight, 2, |b| {
            read_u16(b, big_endian) as f32
        }))),
        Layout::Scalar16i => Pixels::Gray(PixelBuf::Owned(stretch(&tight, 2, |b| {
            read_i16(b, big_endian) as f32
        }))),
        Layout::Scalar32f => Pixels::Gray(PixelBuf::Owned(stretch(&tight, 4, |b| {
            f32::from_bits(read_u32(b, big_endian))
        }))),
    })
}

fn read_u16(b: &[u8], be: bool) -> u16 {
    let a: [u8; 2] = b.try_into().unwrap();
    if be {
        u16::from_be_bytes(a)
    } else {
        u16::from_le_bytes(a)
    }
}
fn read_i16(b: &[u8], be: bool) -> i16 {
    read_u16(b, be) as i16
}
fn read_u32(b: &[u8], be: bool) -> u32 {
    let a: [u8; 4] = b.try_into().unwrap();
    if be {
        u32::from_be_bytes(a)
    } else {
        u32::from_le_bytes(a)
    }
}

/// 交换每个像素的 R 与 B；`bpp` 是每像素字节数（alpha 不动）。
fn swap_red_blue(buf: &[u8], bpp: usize) -> Vec<u8> {
    let mut v = buf.to_vec();
    for px in v.chunks_exact_mut(bpp) {
        px.swap(0, 2);
    }
    v
}

/// 4 字节像素去掉最后一个分量（alpha），保留前 3 个。
fn drop_alpha(buf: &[u8]) -> Vec<u8> {
    buf.as_chunks::<4>()
        .0
        .iter()
        .flat_map(|px| [px[0], px[1], px[2]])
        .collect()
}

/// 单通道多字节像素拉伸到 0–255。
fn stretch(buf: &[u8], bpp: usize, read: impl Fn(&[u8]) -> f32) -> Vec<u8> {
    let mut lo = f32::INFINITY;
    let mut hi = f32::NEG_INFINITY;
    for p in buf.chunks_exact(bpp) {
        let v = read(p);
        if v.is_finite() {
            lo = lo.min(v);
            hi = hi.max(v);
        }
    }
    buf.chunks_exact(bpp)
        .map(|p| {
            let v = read(p);
            if v.is_finite() && hi > lo {
                ((v - lo) / (hi - lo) * 255.0).round().clamp(0.0, 255.0) as u8
            } else {
                0
            }
        })
        .collect()
}

/// 把 8 位像素写成 BMP（Windows BITMAPINFOHEADER，不压缩）。灰度用调色板，彩色用 24 位。
/// BMP 的行序是从下往上，每行补齐到 4 字节。
pub fn encode_bmp(width: u32, height: u32, pixels: &Pixels) -> Vec<u8> {
    let (w, h) = (width as usize, height as usize);
    let (bpp, src_row, palette_bytes) = match pixels {
        Pixels::Gray(_) => (8u16, w, 256 * 4),
        Pixels::Bgr(_) => (24u16, w * 3, 0),
    };
    let dst_row = (src_row + 3) & !3;
    let data_offset = 14 + 40 + palette_bytes;
    let file_size = data_offset + dst_row * h;
    let mut out = Vec::with_capacity(file_size);

    // 文件头（14 字节）：magic、文件大小、两个保留的 u16、像素数据起点
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&(file_size as u32).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(data_offset as u32).to_le_bytes());
    // 信息头（40 字节）
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    out.extend_from_slice(&(height as i32).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // planes
    out.extend_from_slice(&bpp.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&0u32.to_le_bytes()); // 图像大小，BI_RGB 下可以为 0
    out.extend_from_slice(&2835u32.to_le_bytes()); // 72 dpi
    out.extend_from_slice(&2835u32.to_le_bytes());
    out.extend_from_slice(&(if palette_bytes > 0 { 256u32 } else { 0u32 }).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    // 灰度调色板：B、G、R、保留
    if palette_bytes > 0 {
        for g in 0..=255u8 {
            out.extend_from_slice(&[g, g, g, 0]);
        }
    }

    let src: &[u8] = match pixels {
        Pixels::Gray(b) => b,
        Pixels::Bgr(b) => b,
    };
    for y in (0..h).rev() {
        let row = &src[y * src_row..(y + 1) * src_row];
        out.extend_from_slice(row);
        out.resize(out.len() + (dst_row - src_row), 0);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// CDR（小端）写入器：对齐相对封装头之后的负载起点，与 rclcpp 的序列化一致。
    struct Cdr(Vec<u8>);
    impl Cdr {
        fn new() -> Self {
            Cdr(vec![0x00, 0x01, 0x00, 0x00])
        }
        fn align(&mut self, n: usize) {
            while !(self.0.len() - 4).is_multiple_of(n) {
                self.0.push(0);
            }
        }
        fn u32(&mut self, v: u32) {
            self.align(4);
            self.0.extend_from_slice(&v.to_le_bytes());
        }
        fn u8(&mut self, v: u8) {
            self.0.push(v);
        }
        fn string(&mut self, s: &str) {
            self.u32(s.len() as u32 + 1);
            self.0.extend_from_slice(s.as_bytes());
            self.0.push(0);
        }
    }

    /// ROS1 序列化写入器：无封装头、无对齐。
    struct Ros1(Vec<u8>);
    impl Ros1 {
        fn u32(&mut self, v: u32) {
            self.0.extend_from_slice(&v.to_le_bytes());
        }
        fn string(&mut self, s: &str) {
            self.u32(s.len() as u32 + 1);
            self.0.extend_from_slice(s.as_bytes());
            self.0.push(0);
        }
    }

    fn ros2_image(
        width: u32,
        height: u32,
        encoding: &str,
        step: u32,
        data: &[u8],
        big_endian: bool,
    ) -> Vec<u8> {
        let mut w = Cdr::new();
        w.u32(12); // header.stamp.sec
        w.u32(345); // header.stamp.nanosec
        w.string("cam");
        w.u32(height);
        w.u32(width);
        w.string(encoding);
        w.u8(big_endian as u8);
        w.u32(step);
        w.u32(data.len() as u32);
        w.0.extend_from_slice(data);
        w.0
    }

    fn ros1_compressed(format: &str, data: &[u8]) -> Vec<u8> {
        let mut w = Ros1(vec![]);
        w.u32(7); // header.seq
        w.u32(12);
        w.u32(345);
        w.string("cam");
        w.string(format);
        w.u32(data.len() as u32);
        w.0.extend_from_slice(data);
        w.0
    }

    /// 读 BMP 头里的关键字段。
    struct Bmp<'a> {
        bytes: &'a [u8],
        data_offset: usize,
        width: i32,
        height: i32,
        bpp: u16,
    }
    impl<'a> Bmp<'a> {
        fn parse(bytes: &'a [u8]) -> Self {
            assert_eq!(&bytes[0..2], b"BM");
            let u32at = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
            let i32at = |i: usize| i32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
            let u16at = |i: usize| u16::from_le_bytes(bytes[i..i + 2].try_into().unwrap());
            let out = Bmp {
                bytes,
                data_offset: u32at(10) as usize,
                width: i32at(18),
                height: i32at(22),
                bpp: u16at(28),
            };
            assert_eq!(
                u32at(2) as usize,
                bytes.len(),
                "文件头里的大小应等于实际字节数"
            );
            assert_eq!(u32at(14), 40, "信息头大小");
            assert_eq!(u32at(30), 0, "不压缩");
            out
        }
        /// 图像坐标 (x, y)（y 向下）处的像素；24 位返回 BGR，8 位返回调色板下标。
        fn pixel(&self, x: usize, y: usize) -> Vec<u8> {
            let n = self.bpp as usize / 8;
            let row = ((self.width as usize * n) + 3) & !3;
            let file_row = self.height as usize - 1 - y; // 行序从下往上
            let i = self.data_offset + file_row * row + x * n;
            self.bytes[i..i + n].to_vec()
        }
    }

    #[test]
    fn ros2_bgr_image_maps_to_bmp_with_pixels_unchanged() {
        // 3×2 的 bgr8：每行 9 字节，行末补 3 字节到 step = 12
        let mut data = Vec::new();
        let colors = [
            [255u8, 0, 0],
            [0, 255, 0],
            [0, 0, 255],
            [10, 20, 30],
            [200, 100, 50],
            [1, 2, 3],
        ];
        for (i, c) in colors.iter().enumerate() {
            data.extend_from_slice(c);
            if i == 2 {
                data.extend_from_slice(&[0xee; 3]); // 第一行行末的填充
            }
        }
        let msg = ros2_image(3, 2, "bgr8", 12, &data, false);
        let RosImage::Raw {
            frame_id,
            width,
            height,
            encoding,
            step,
            data,
            ..
        } = parse_ros_image(&msg, Wire::Cdr, false).unwrap()
        else {
            panic!("应是原始图像");
        };
        assert_eq!(
            (frame_id.as_str(), width, height, encoding.as_str(), step),
            ("cam", 3, 2, "bgr8", 12)
        );
        let pixels = pixels_of(width, height, &encoding, false, step, data).unwrap();
        assert!(
            matches!(pixels, Pixels::Bgr(PixelBuf::Owned(_))),
            "行末有填充，应另建一份去掉填充"
        );
        let bytes = encode_bmp(width, height, &pixels);
        let bmp = Bmp::parse(&bytes);
        assert_eq!((bmp.width, bmp.height, bmp.bpp), (3, 2, 24));
        assert_eq!(
            bmp.data_offset,
            14 + 40,
            "彩色图没有调色板，像素紧跟在两个头之后"
        );
        // BMP 本来就是 BGR 序：源是 bgr8，所以原样对应（BMP 文件里的 BGR 读出来与源逐字节相同）
        for (i, c) in colors.iter().enumerate() {
            assert_eq!(bmp.pixel(i % 3, i / 3), c.to_vec(), "像素 {i}");
        }
    }

    #[test]
    fn rgb_swaps_to_bgr_and_rgba_drops_alpha() {
        let rgb = [1u8, 2, 3, 4, 5, 6];
        let msg = ros2_image(2, 1, "rgb8", 6, &rgb, false);
        let RosImage::Raw {
            width,
            height,
            encoding,
            step,
            data,
            ..
        } = parse_ros_image(&msg, Wire::Cdr, false).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            pixels_of(width, height, &encoding, false, step, data).unwrap(),
            Pixels::Bgr(PixelBuf::Owned(vec![3, 2, 1, 6, 5, 4]))
        );

        let rgba = [1u8, 2, 3, 255, 4, 5, 6, 128];
        let msg = ros2_image(2, 1, "rgba8", 8, &rgba, false);
        let RosImage::Raw {
            width,
            height,
            encoding,
            step,
            data,
            ..
        } = parse_ros_image(&msg, Wire::Cdr, false).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            pixels_of(width, height, &encoding, false, step, data).unwrap(),
            Pixels::Bgr(PixelBuf::Owned(vec![3, 2, 1, 6, 5, 4]))
        );

        let bgra = [1u8, 2, 3, 255, 4, 5, 6, 128];
        let msg = ros2_image(2, 1, "bgra8", 8, &bgra, false);
        let RosImage::Raw {
            width,
            height,
            encoding,
            step,
            data,
            ..
        } = parse_ros_image(&msg, Wire::Cdr, false).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            pixels_of(width, height, &encoding, false, step, data).unwrap(),
            Pixels::Bgr(PixelBuf::Owned(vec![1, 2, 3, 4, 5, 6]))
        );
    }

    #[test]
    fn mono8_uses_palette_bmp() {
        let data: Vec<u8> = (0..8u8).collect();
        let msg = ros2_image(4, 2, "mono8", 4, &data, false);
        let RosImage::Raw {
            width,
            height,
            encoding,
            step,
            data,
            ..
        } = parse_ros_image(&msg, Wire::Cdr, false).unwrap()
        else {
            panic!()
        };
        let pixels = pixels_of(width, height, &encoding, false, step, data).unwrap();
        assert!(
            matches!(pixels, Pixels::Gray(PixelBuf::Borrowed(_))),
            "没有行填充时应直接借用源数据"
        );
        let bytes = encode_bmp(width, height, &pixels);
        assert_eq!(
            bytes.len(),
            14 + 40 + 256 * 4 + 4 * 2,
            "两个头 + 调色板 + 2 行 × 4 字节"
        );
        let bmp = Bmp::parse(&bytes);
        assert_eq!((bmp.width, bmp.height, bmp.bpp), (4, 2, 8));
        assert_eq!(
            bmp.data_offset,
            14 + 40 + 256 * 4,
            "灰度图在像素前有 256 色调色板"
        );
        assert_eq!(&bytes[54..58], &[0, 0, 0, 0], "调色板第 0 项是黑");
        assert_eq!(
            &bytes[54 + 255 * 4..54 + 255 * 4 + 3],
            &[255, 255, 255],
            "第 255 项是白"
        );
        assert_eq!(
            bmp.pixel(3, 1),
            vec![7],
            "调色板下标就是灰度值：第二行最后一个像素的数据是 7"
        );
    }

    #[test]
    fn mono16_is_stretched_by_frame_min_max_in_either_byte_order() {
        // 2×2 的 16UC1：1000、2000、3000、4000 → 0、85、170、255
        let values: [u16; 4] = [1000, 2000, 3000, 4000];
        for big_endian in [false, true] {
            let data: Vec<u8> = values
                .iter()
                .flat_map(|v| {
                    if big_endian {
                        v.to_be_bytes()
                    } else {
                        v.to_le_bytes()
                    }
                })
                .collect();
            let msg = ros2_image(2, 2, "16UC1", 4, &data, big_endian);
            let RosImage::Raw {
                width,
                height,
                encoding,
                is_bigendian,
                step,
                data,
                ..
            } = parse_ros_image(&msg, Wire::Cdr, false).unwrap()
            else {
                panic!()
            };
            assert_eq!(is_bigendian, big_endian);
            assert_eq!(
                pixels_of(width, height, &encoding, is_bigendian, step, data).unwrap(),
                Pixels::Gray(PixelBuf::Owned(vec![0, 85, 170, 255])),
                "大端 {big_endian}"
            );
        }
    }

    #[test]
    fn float_depth_stretches_and_blanks_non_finite() {
        // 0.5 m、1.0 m、NaN、0.75 m → 0、255、0、128
        let data: Vec<u8> = [0.5f32, 1.0, f32::NAN, 0.75]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let msg = ros2_image(2, 2, "32FC1", 8, &data, false);
        let RosImage::Raw {
            width,
            height,
            encoding,
            is_bigendian,
            step,
            data,
            ..
        } = parse_ros_image(&msg, Wire::Cdr, false).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            pixels_of(width, height, &encoding, is_bigendian, step, data).unwrap(),
            Pixels::Gray(PixelBuf::Owned(vec![0, 255, 0, 128]))
        );
    }

    #[test]
    fn ros1_compressed_image_is_passed_through() {
        let png = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3];
        let msg = ros1_compressed("png", &png);
        assert_eq!(
            parse_ros_image(&msg, Wire::Ros1, true).unwrap(),
            RosImage::Compressed {
                frame_id: "cam".into(),
                format: "png".into(),
                data: &png
            }
        );
    }

    #[test]
    fn ros1_raw_image_is_parsed_without_alignment() {
        // ROS1：Header 多一个 seq，字段紧挨着——is_bigendian 之后直接就是 step，没有填充
        let mut w = Ros1(vec![]);
        w.u32(9); // header.seq
        w.u32(12); // stamp.sec
        w.u32(345); // stamp.nsec
        w.string("cam");
        w.u32(1); // height
        w.u32(2); // width
        w.string("mono8");
        w.0.push(1); // is_bigendian
        w.0.extend_from_slice(&2u32.to_le_bytes()); // step
        w.u32(2);
        w.0.extend_from_slice(&[10, 200]);
        assert_eq!(
            parse_ros_image(&w.0, Wire::Ros1, false).unwrap(),
            RosImage::Raw {
                frame_id: "cam".into(),
                width: 2,
                height: 1,
                encoding: "mono8".into(),
                is_bigendian: true,
                step: 2,
                data: &[10, 200],
            }
        );
    }

    #[test]
    fn bad_inputs_are_errors_not_panics() {
        let data = [1u8, 2, 3, 4];
        let msg = ros2_image(2, 1, "bgr8", 6, &data, false);
        let RosImage::Raw {
            width,
            height,
            data,
            ..
        } = parse_ros_image(&msg, Wire::Cdr, false).unwrap()
        else {
            panic!()
        };
        let err = |encoding: &str, step: u32, data: &[u8]| {
            pixels_of(width, height, encoding, false, step, data).unwrap_err()
        };
        assert!(err("yuv420", 6, data).contains("不支持的像素编码"));
        assert!(err("bgr8", 5, data).contains("step"));
        assert!(err("bgr8", 6, data).contains("像素数据不够"));
        assert_eq!(
            pixels_of(0, 1, "mono8", false, 1, data).unwrap_err(),
            "图像的宽或高为 0"
        );

        // 截断的消息：任意长度都只会得到错误，不会 panic
        let full = ros2_image(4, 2, "mono8", 4, &[0; 8], false);
        for n in 0..full.len() {
            assert!(
                parse_ros_image(&full[..n], Wire::Cdr, false).is_err(),
                "长度 {n}"
            );
            assert!(
                parse_ros_image(&full[..n], Wire::Ros1, false).is_err(),
                "ROS1 长度 {n}"
            );
        }
    }
}

#[test]
fn packed_uyvy_levels_and_stride() {
    let data = [128, 16, 128, 235, 0, 0, 90, 81, 240, 81];
    assert_eq!(
        pixels_of(2, 2, "uyvy", false, 6, &data).unwrap(),
        Pixels::Bgr(PixelBuf::Owned(vec![
            0, 0, 0, 255, 255, 255, 0, 0, 255, 0, 0, 255
        ]))
    );
    assert!(pixels_of(2, 2, "uyvy", false, 6, &data[..9]).is_err());
    assert!(pixels_of(3, 1, "uyvy", false, 6, &data).is_err());
}

#[test]
fn planar_video_levels() {
    assert_eq!(
        pixels_of(2, 2, "yuv420p", false, 3, &[16, 235, 16, 235, 128, 128]).unwrap(),
        Pixels::Bgr(PixelBuf::Owned(vec![
            0, 0, 0, 255, 255, 255, 0, 0, 0, 255, 255, 255
        ]))
    );
    assert!(pixels_of(2, 2, "yuv420p", false, 3, &[16; 5]).is_err());
}
