//! 点云消息解码：foxglove.PointCloud（protobuf wire）/ sensor_msgs/PointCloud2（CDR）。
//!
//! 与 xv-codec-video::pb 的 wire 扫描器同一思路：无 schema 编译、按字段号遍历。
//! 输出统一的 PackedPointCloud（字段名 + 偏移 + foxglove NumericType + 原始 buffer），
//! 顶点展开与着色由前端完成。纯函数，x86_64 下可直接单测。

/// foxglove NumericType（与 PointField datatype 显式区分，解析时映射）。
pub mod numeric {
    pub const UNKNOWN: u8 = 0;
    pub const UINT8: u8 = 1;
    pub const INT8: u8 = 2;
    pub const UINT16: u8 = 3;
    pub const INT16: u8 = 4;
    pub const UINT32: u8 = 5;
    pub const INT32: u8 = 6;
    pub const FLOAT32: u8 = 7;
    pub const FLOAT64: u8 = 8;
}

/// sensor_msgs/PointField.datatype
pub mod point_field {
    pub const INT8: u8 = 1;
    pub const UINT8: u8 = 2;
    pub const INT16: u8 = 3;
    pub const UINT16: u8 = 4;
    pub const INT32: u8 = 5;
    pub const UINT32: u8 = 6;
    pub const FLOAT32: u8 = 7;
    pub const FLOAT64: u8 = 8;
}

/// PointField datatype -> foxglove NumericType（两者 8/7 位次不同，INT8/UINT8 互换）。
pub fn point_field_to_numeric(dt: u8) -> u8 {
    match dt {
        point_field::INT8 => numeric::INT8,
        point_field::UINT8 => numeric::UINT8,
        point_field::INT16 => numeric::INT16,
        point_field::UINT16 => numeric::UINT16,
        point_field::INT32 => numeric::INT32,
        point_field::UINT32 => numeric::UINT32,
        point_field::FLOAT32 => numeric::FLOAT32,
        point_field::FLOAT64 => numeric::FLOAT64,
        _ => numeric::UNKNOWN,
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PackedPointCloud {
    pub frame_id: String,
    /// pose.position（米）
    pub position: [f64; 3],
    /// pose.orientation 四元数 xyzw
    pub orientation: [f64; 4],
    pub point_stride: u32,
    /// (name, offset_bytes, foxglove NumericType)
    pub fields: Vec<(String, u32, u8)>,
    pub data: Vec<u8>,
}

impl PackedPointCloud {
    /// 点数（point_stride 为 0 或 data 为空时为 0）。
    pub fn count(&self) -> u32 {
        if self.point_stride == 0 {
            return 0;
        }
        (self.data.len() / self.point_stride as usize) as u32
    }
}

// ---------------- protobuf wire ----------------

#[derive(Clone, Debug, PartialEq)]
pub enum PbVal {
    Varint(u64),
    Fixed64([u8; 8]),
    Fixed32([u8; 4]),
    Bytes(Vec<u8>),
}

impl PbVal {
    pub fn as_u64(&self) -> u64 {
        match self {
            PbVal::Varint(v) => *v,
            _ => 0,
        }
    }
    pub fn as_bytes(&self) -> &[u8] {
        match self {
            PbVal::Bytes(b) => b,
            _ => &[],
        }
    }
    /// length-delimited 子消息再次扫描。
    pub fn as_fields(&self) -> Vec<(u32, PbVal)> {
        match self {
            PbVal::Bytes(b) => pb_scan(b),
            _ => Vec::new(),
        }
    }
}

/// 全量扫描：返回按出现顺序的 (字段号, 值)。
pub fn pb_scan(buf: &[u8]) -> Vec<(u32, PbVal)> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < buf.len() {
        let (key, np) = match read_varint(buf, pos) {
            Some(v) => v,
            None => break,
        };
        pos = np;
        let fnum = (key >> 3) as u32;
        let wt = (key & 7) as u8;
        match wt {
            0 => {
                let (v, np) = match read_varint(buf, pos) {
                    Some(v) => v,
                    None => break,
                };
                pos = np;
                out.push((fnum, PbVal::Varint(v)));
            }
            1 => {
                if pos + 8 > buf.len() {
                    break;
                }
                let mut b = [0u8; 8];
                b.copy_from_slice(&buf[pos..pos + 8]);
                pos += 8;
                out.push((fnum, PbVal::Fixed64(b)));
            }
            2 => {
                let (len, np) = match read_varint(buf, pos) {
                    Some(v) => v,
                    None => break,
                };
                let len = len as usize;
                if np + len > buf.len() {
                    break;
                }
                out.push((fnum, PbVal::Bytes(buf[np..np + len].to_vec())));
                pos = np + len;
            }
            5 => {
                if pos + 4 > buf.len() {
                    break;
                }
                let mut b = [0u8; 4];
                b.copy_from_slice(&buf[pos..pos + 4]);
                pos += 4;
                out.push((fnum, PbVal::Fixed32(b)));
            }
            _ => break, // 3/4（group）已废弃，遇到即停
        }
    }
    out
}

fn read_varint(buf: &[u8], mut pos: usize) -> Option<(u64, usize)> {
    let mut v: u64 = 0;
    let mut shift = 0;
    loop {
        let b = *buf.get(pos)?;
        pos += 1;
        v |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            return Some((v, pos));
        }
        shift += 7;
        if shift >= 64 {
            return None;
        }
    }
}

fn f64_from_fixed64_le(b: &[u8]) -> f64 {
    let mut a = [0u8; 8];
    a.copy_from_slice(b);
    f64::from_le_bytes(a)
}

/// foxglove.PointCloud（protobuf）。
/// 字段：1 timestamp{1:sec,2:nsec}、2 frame_id、3 pose{1:position{1:x,2:y,3:z},2:orientation{1..4 xyzw}}、
/// 4 point_stride、5 repeated PackedElementField{1:name,2:offset,3:type}、6 data。
pub fn parse_pointcloud_protobuf(buf: &[u8]) -> Result<PackedPointCloud, String> {
    let mut out = PackedPointCloud {
        frame_id: String::new(),
        position: [0.0; 3],
        orientation: [0.0, 0.0, 0.0, 1.0],
        point_stride: 0,
        fields: Vec::new(),
        data: Vec::new(),
    };
    for (fnum, val) in pb_scan(buf) {
        match fnum {
            2 => out.frame_id = String::from_utf8_lossy(val.as_bytes()).into_owned(),
            3 => {
                for (pf, pv) in val.as_fields() {
                    match pf {
                        1 => {
                            for (cf, cv) in pv.as_fields() {
                                if (1..=3).contains(&cf) {
                                    // double 以 fixed64 wire 编码（proto3 double = wire type 1）
                                    // pb_scan 返回 Fixed64；as_fields 的 Bytes 场景是 length-delimited 消息。
                                    if let PbVal::Fixed64(b) = cv {
                                        out.position[cf as usize - 1] = f64_from_fixed64_le(&b);
                                    }
                                }
                            }
                        }
                        2 => {
                            for (cf, cv) in pv.as_fields() {
                                if (1..=4).contains(&cf) {
                                    if let PbVal::Fixed64(b) = cv {
                                        out.orientation[cf as usize - 1] = f64_from_fixed64_le(&b);
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            4 => out.point_stride = val.as_u64() as u32,
            5 => {
                let mut name = String::new();
                let mut offset = 0u32;
                let mut ty = 0u8;
                for (ff, fv) in val.as_fields() {
                    match ff {
                        1 => name = String::from_utf8_lossy(fv.as_bytes()).into_owned(),
                        2 => offset = fv.as_u64() as u32,
                        3 => ty = fv.as_u64() as u8,
                        _ => {}
                    }
                }
                out.fields.push((name, offset, ty));
            }
            6 => out.data = val.as_bytes().to_vec(),
            _ => {}
        }
    }
    Ok(out)
}

// ---------------- CDR（ROS 2） ----------------

struct CdrReader<'a> {
    buf: &'a [u8],
    pos: usize,
    le: bool,
}

impl<'a> CdrReader<'a> {
    fn align(&mut self, n: usize) {
        let rem = self.pos % n;
        if rem != 0 {
            self.pos += n - rem;
        }
    }
    fn u8(&mut self) -> Result<u8, String> {
        let b = *self.buf.get(self.pos).ok_or("CDR 越界")?;
        self.pos += 1;
        Ok(b)
    }
    fn u32(&mut self) -> Result<u32, String> {
        self.align(4);
        let b = self.buf.get(self.pos..self.pos + 4).ok_or("CDR 越界")?;
        self.pos += 4;
        Ok(if self.le {
            u32::from_le_bytes(b.try_into().unwrap())
        } else {
            u32::from_be_bytes(b.try_into().unwrap())
        })
    }
    fn string(&mut self) -> Result<String, String> {
        let len = self.u32()? as usize;
        let b = self.buf.get(self.pos..self.pos + len).ok_or("CDR 越界")?;
        self.pos += len;
        // 去掉结尾 NUL
        let s = b.strip_suffix(&[0u8]).unwrap_or(b);
        Ok(String::from_utf8_lossy(s).into_owned())
    }
    fn bytes(&mut self, len: usize) -> Result<&'a [u8], String> {
        let b = self.buf.get(self.pos..self.pos + len).ok_or("CDR 越界")?;
        self.pos += len;
        Ok(b)
    }
}

/// sensor_msgs/msg/PointCloud2（ROS 2 CDR，含 4 字节封装头）。
pub fn parse_pointcloud_cdr(buf: &[u8]) -> Result<PackedPointCloud, String> {
    if buf.len() < 4 {
        return Err("CDR 过短".into());
    }
    // 封装头：[0]=0x00，[1]=0x01/0x03 小端、0x00/0x02 大端，[2..4] 保留
    let le = matches!(buf[1], 0x01 | 0x03);
    let mut r = CdrReader { buf, pos: 4, le };
    // Header: stamp.sec(i32) stamp.nanosec(u32) frame_id(string)
    let _sec = r.u32()?;
    let _nsec = r.u32()?;
    let frame_id = r.string()?;
    let _height = r.u32()?;
    let _width = r.u32()?;
    // fields: align(4) + count
    let n_fields = r.u32()?;
    let mut fields = Vec::with_capacity(n_fields as usize);
    for _ in 0..n_fields {
        let name = r.string()?;
        let offset = r.u32()?;
        let datatype = r.u8()?;
        let _count = r.u32()?;
        fields.push((name, offset, point_field_to_numeric(datatype)));
    }
    let point_stride = r.u32()?;
    let _row_step = r.u32()?;
    let n_data = r.u32()? as usize;
    let data = r.bytes(n_data)?.to_vec();
    Ok(PackedPointCloud {
        frame_id,
        position: [0.0; 3],
        orientation: [0.0, 0.0, 0.0, 1.0],
        point_stride,
        fields,
        data,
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
    fn key(fnum: u32, wt: u8) -> Vec<u8> {
        varint(((fnum << 3) | wt as u32) as u64)
    }
    fn tag_bytes(fnum: u32, b: &[u8]) -> Vec<u8> {
        let mut out = key(fnum, 2);
        out.extend(varint(b.len() as u64));
        out.extend_from_slice(b);
        out
    }

    #[test]
    fn protobuf_pointcloud_roundtrip() {
        // pose.position = (1,2,3)（嵌套 position message），orientation 默认；
        // stride 16；字段 x(F32@0)
        let mut position = Vec::new();
        for (i, v) in [1.0f64, 2.0, 3.0].iter().enumerate() {
            position.extend(key((i + 1) as u32, 1));
            position.extend(v.to_le_bytes());
        }
        let mut pose = Vec::new();
        pose.extend(tag_bytes(1, &position));
        let mut field1 = Vec::new();
        field1.extend(key(1, 2));
        field1.extend(varint(1));
        field1.push(b'x');
        field1.extend(key(2, 0));
        field1.extend(varint(0));
        field1.extend(key(3, 0));
        field1.extend(varint(7)); // FLOAT32
        let mut msg = Vec::new();
        msg.extend(key(2, 2));
        msg.extend(varint(5));
        msg.extend(b"laser");
        msg.extend(tag_bytes(3, &pose));
        msg.extend(key(4, 0));
        msg.extend(varint(16));
        msg.extend(tag_bytes(5, &field1));
        msg.extend(tag_bytes(6, &[0u8; 32]));
        let pc = parse_pointcloud_protobuf(&msg).unwrap();
        assert_eq!(pc.frame_id, "laser");
        assert_eq!(pc.position, [1.0, 2.0, 3.0]);
        assert_eq!(pc.point_stride, 16);
        assert_eq!(pc.fields, vec![("x".into(), 0, numeric::FLOAT32)]);
        assert_eq!(pc.data.len(), 32);
        assert_eq!(pc.count(), 2);
    }

    #[test]
    fn cdr_pointcloud_roundtrip() {
        // 手工构造 LE CDR：封装头 + Header + 1x2 云（显式对齐填充）
        let mut b: Vec<u8> = vec![0x00, 0x01, 0x00, 0x00]; // pos 4
        b.extend(0i32.to_le_bytes()); // sec, pos 8
        b.extend(0u32.to_le_bytes()); // nanosec, pos 12
        b.extend(5u32.to_le_bytes()); // frame_id len（"base"+NUL）, pos 16
        b.extend(b"base\0"); // pos 21
        b.extend([0u8, 0, 0]); // pad → 24
        b.extend(1u32.to_le_bytes()); // height, 28
        b.extend(2u32.to_le_bytes()); // width, 32
        b.extend(1u32.to_le_bytes()); // fields count, 36
        b.extend(10u32.to_le_bytes()); // name len, 40
        b.extend(b"intensity\0"); // pos 50
        b.extend([0u8, 0]); // pad → 52
        b.extend(0u32.to_le_bytes()); // offset, 56
        b.push(7); // FLOAT32, pos 57
        b.extend([0u8, 0, 0]); // pad → 60
        b.extend(1u32.to_le_bytes()); // count, 64
        b.extend(4u32.to_le_bytes()); // point_step, 68
        b.extend(4u32.to_le_bytes()); // row_step, 72
        b.extend(8u32.to_le_bytes()); // data len, 76
        b.extend([1u8, 2, 3, 4, 5, 6, 7, 8]); // pos 84
        b.push(1); // is_dense
        let pc = parse_pointcloud_cdr(&b).unwrap();
        assert_eq!(pc.frame_id, "base");
        assert_eq!(pc.point_stride, 4);
        assert_eq!(pc.fields, vec![("intensity".into(), 0, numeric::FLOAT32)]);
        assert_eq!(pc.data.len(), 8);
        assert_eq!(pc.count(), 2);
    }
}
