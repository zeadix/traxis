//! 消息定义文本 → 类型注册表；消息字节 → JSON 值；值上的路径取值。
//!
//! 转换期（为 Plot 预计算数值路径与摘要）和运行时（Plot 取序列、面板取数）共用这一层，
//! 所以放在 xv-rosmsg 而不是 wasm 绑定里。

use serde_json::Value;

use crate::decode::{Decoder, Wire};
use crate::msg::TypeRegistry;

/// 解析 ROS 消息定义文本，返回 (类型名, 字段文本) 列表，首项是根类型。
///
/// 三种写法都要认，因为不同来源不一样：
/// - 纯 .msg 文本（ROS2 的 message_definitions、MCAP schema）：首行就是字段或注释，没有类型名行；
/// - ROS1 bag 的 message_definition：同样是字段在前，嵌套类型由 `MSG: pkg/Type` 引出，
///   段与段之间是一行等号；
/// - 首行是类型名、字段在后。
///
/// 区分第三种写法的依据：字段行一定含空白（"类型 名字"），类型名行一定不含。
pub fn parse_ros_definition(text: &str, root_name: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut name: Option<String> = None;
    let mut body: Vec<&str> = Vec::new();
    // 当前段是否已出现过内容行
    let mut started = false;
    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        // 段分隔线（ROS1 约定 80 个等号；宽松认定）
        if t.len() >= 10 && t.chars().all(|c| c == '=') {
            push_definition(&mut out, &mut name, &mut body);
            started = false;
            continue;
        }
        if let Some(nested) = t.strip_prefix("MSG:") {
            push_definition(&mut out, &mut name, &mut body);
            name = Some(nested.trim().to_string());
            started = true;
            continue;
        }
        if !started {
            started = true;
            name = Some(root_name.to_string());
            let is_type_name_line = !t.starts_with('#') && !t.chars().any(char::is_whitespace);
            if is_type_name_line {
                continue;
            }
        }
        body.push(line);
    }
    push_definition(&mut out, &mut name, &mut body);
    out
}

fn push_definition(
    out: &mut Vec<(String, String)>,
    name: &mut Option<String>,
    body: &mut Vec<&str>,
) {
    if let Some(n) = name.take() {
        out.push((n, body.join("\n")));
    }
    body.clear();
}

/// 一条消息的定义，来自 MCAP 的 schema 记录或 rosbag2 的 message_definitions 表。
pub struct Definition<'a> {
    /// 形如 `std_msgs/msg/Int32`（ROS2）或 `std_msgs/Int32`（ROS1）
    pub type_name: &'a str,
    /// `ros2msg` / `ros1msg` / `ros2idl`
    pub encoding: &'a str,
    /// 定义文本：纯 .msg，或带嵌套类型的复合文本
    pub text: &'a [u8],
}

/// 消息编码（XVP 通道的 message_encoding）对应的线格式；不认识的返回 None。
pub fn wire_of(message_encoding: &str) -> Option<Wire> {
    match message_encoding.to_ascii_lowercase().as_str() {
        "cdr" => Some(Wire::Cdr),
        "ros1" => Some(Wire::Ros1),
        _ => None,
    }
}

impl Definition<'_> {
    /// 由定义构建类型注册表。
    ///
    /// 定义编码不是 .msg 文本（如 ros2idl）时返回 None——那种文本这里解析不了，
    /// 调用方据此把该通道当作「没有可画的数值字段」，而不是报错。
    /// 文本里没给出 Header 的定义时补一份内置的：ROS1 与 ROS2 的 Header 字段不同，
    /// 不能共用一份。
    pub fn registry(&self) -> Option<TypeRegistry> {
        let is_msg_text = |e: &str| {
            matches!(
                e.to_ascii_lowercase().as_str(),
                "ros1msg" | "ros2msg" | "msg"
            )
        };
        if !is_msg_text(self.encoding) {
            return None;
        }
        let text = std::str::from_utf8(self.text).ok()?;
        let is_ros1 = self.encoding.eq_ignore_ascii_case("ros1msg");
        let dialect = if is_ros1 {
            crate::msg::Dialect::Ros1
        } else {
            crate::msg::Dialect::Ros2
        };
        let mut reg = TypeRegistry::new();
        for (ty, body) in parse_ros_definition(text, self.type_name) {
            reg.insert_in(&ty, &body, dialect);
        }
        if reg.get("std_msgs/Header").is_none() {
            let builtin = if is_ros1 {
                "uint32 seq\ntime stamp\nstring frame_id\n"
            } else {
                "builtin_interfaces/Time stamp\nstring frame_id\n"
            };
            reg.insert_in("std_msgs/Header", builtin, dialect);
        }
        Some(reg)
    }
}

/// 把一条消息解成 JSON 值。编码不认识、或解码失败时返回 None。
pub fn decode_message(
    encoding: &str,
    reg: &TypeRegistry,
    type_name: &str,
    data: &[u8],
) -> Option<Value> {
    Decoder::new(reg)
        .decode(type_name, data, wire_of(encoding)?)
        .ok()
}

/// 按点分路径从值里取一个数：每一段是对象键或数组下标（如 `pose.position.x`、`ranges.0`）。
/// 与转换期生成的数值路径同一套写法。
pub fn path_number(v: &Value, path: &str) -> Option<f64> {
    let mut cur = v;
    for seg in path.split('.') {
        cur = match cur {
            Value::Object(m) => m.get(seg)?,
            Value::Array(a) => a.get(seg.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    value_number(cur)
}

/// 解码出的值里的数：JSON 数，或解码时写成字符串的 inf / -inf / nan（见 `decode::float_value`）。别的一律 None。
pub fn value_number(v: &Value) -> Option<f64> {
    if let Some(n) = v.as_f64() {
        return Some(n);
    }
    match v.as_str()? {
        "inf" => Some(f64::INFINITY),
        "-inf" => Some(f64::NEG_INFINITY),
        "nan" => Some(f64::NAN),
        _ => None,
    }
}

#[cfg(test)]
mod ros_definition_tests {
    use super::{decode_message, parse_ros_definition, path_number, wire_of, Definition};

    fn parts(text: &str, root: &str) -> Vec<(String, String)> {
        parse_ros_definition(text, root)
    }

    #[test]
    fn plain_msg_text_has_no_type_name_line() {
        // ROS2 的 message_definitions、MCAP schema 都是这个形态：首行就是字段
        let d = parts("int32 data\n", "std_msgs/msg/Int32");
        assert_eq!(
            d,
            vec![("std_msgs/msg/Int32".to_string(), "int32 data".to_string())]
        );
    }

    #[test]
    fn leading_comment_is_kept_as_content() {
        // 首行是注释时不能被当成类型名行，也不能让后面的字段丢失
        let d = parts(
            "# 单条激光扫描\nfloat32 angle_min\nfloat32[] ranges\n",
            "sensor_msgs/msg/LaserScan",
        );
        assert_eq!(d.len(), 1);
        assert_eq!(
            d[0].1,
            "# 单条激光扫描\nfloat32 angle_min\nfloat32[] ranges"
        );
    }

    #[test]
    fn ros1_bag_definition_with_nested_types() {
        // ROS1 bag 的 message_definition：字段在前，嵌套类型由 MSG: 引出，等号行分段
        let text = "std_msgs/Header header\ngeometry_msgs/Pose pose\n\n================================================================================\nMSG: geometry_msgs/Pose\ngeometry_msgs/Point position\n\n================================================================================\nMSG: geometry_msgs/Point\nfloat64 x\n";
        let d = parts(text, "geometry_msgs/PoseStamped");
        assert_eq!(d.len(), 3, "{d:?}");
        assert_eq!(
            d[0],
            (
                "geometry_msgs/PoseStamped".to_string(),
                "std_msgs/Header header\ngeometry_msgs/Pose pose".to_string()
            )
        );
        assert_eq!(
            d[1],
            (
                "geometry_msgs/Pose".to_string(),
                "geometry_msgs/Point position".to_string()
            )
        );
        assert_eq!(
            d[2],
            ("geometry_msgs/Point".to_string(), "float64 x".to_string())
        );
    }

    #[test]
    fn type_name_on_first_line_is_not_a_field() {
        let d = parts("std_msgs/Int32\nint32 data\n", "std_msgs/Int32");
        assert_eq!(
            d,
            vec![("std_msgs/Int32".to_string(), "int32 data".to_string())]
        );
    }

    #[test]
    fn root_type_introduced_by_msg_marker() {
        let d = parts("MSG: std_msgs/Int32\nint32 data", "std_msgs/Int32");
        assert_eq!(
            d,
            vec![("std_msgs/Int32".to_string(), "int32 data".to_string())]
        );
    }

    #[test]
    fn decodes_int32_from_real_shaped_definition() {
        // 端到端：真实写法的定义 → 类型注册表 → 解码。
        // 修复前根类型的字段被整段丢弃，这里会解出空对象。
        for (text, root, bytes, wire) in [
            (
                "int32 data\n",
                "std_msgs/msg/Int32",
                vec![0x00, 0x01, 0x00, 0x00, 42, 0, 0, 0],
                crate::Wire::Cdr,
            ),
            (
                "int32 data\n",
                "std_msgs/Int32",
                vec![42, 0, 0, 0],
                crate::Wire::Ros1,
            ),
        ] {
            let mut reg = crate::TypeRegistry::new();
            for (ty, body) in parse_ros_definition(text, root) {
                reg.insert(&ty, &body);
            }
            let value = crate::Decoder::new(&reg)
                .decode(root, &bytes, wire)
                .expect("应能解码");
            let json = value.to_string();
            assert!(
                json.contains("\"data\"") && json.contains("42"),
                "解码结果：{json}"
            );
        }
    }

    /// 端到端：把向量文件里的定义拼成 rosbag2 写在 message_definitions 里的形态
    /// （根字段在前，依赖类型由 MSG: 引出、等号行分段），走 ros_decode_message
    /// 用的同一条路径——定义解析 → 类型注册 → 解码——并与参考实现逐字段比较。
    ///
    /// 向量由 tests/ros/scripts/gen_decode_vectors.py 生成；三种线格式都跑。
    #[test]
    fn decodes_reference_vectors_through_compound_definitions() {
        let doc: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/decode_vectors.json"))
                .expect("向量文件应为合法 JSON");
        let sep = "=".repeat(80);
        let mut total = 0;
        let mut failures: Vec<String> = Vec::new();
        for (group, wire) in [
            ("cdr_le", crate::Wire::Cdr),
            ("cdr_be", crate::Wire::Cdr),
            ("ros1", crate::Wire::Ros1),
        ] {
            for msg in doc[group]["messages"]
                .as_array()
                .expect("应有 messages 数组")
            {
                let ty = msg["type"].as_str().expect("应有 type");
                let defs = msg["definitions"].as_array().expect("应有 definitions");
                let mut parts = vec![defs[0][1]
                    .as_str()
                    .expect("定义文本")
                    .trim_end()
                    .to_string()];
                for d in &defs[1..] {
                    // std_msgs/msg/Header → std_msgs/Header
                    let short = d[0].as_str().expect("类型名").replace("/msg/", "/");
                    parts.push(format!(
                        "MSG: {short}\n{}",
                        d[1].as_str().expect("定义文本").trim_end()
                    ));
                }
                let text = parts.join(&format!("\n{sep}\n"));
                let mut reg = crate::TypeRegistry::new();
                for (name, body) in parse_ros_definition(&text, ty) {
                    reg.insert(&name, &body);
                }
                for case in msg["cases"].as_array().expect("应有 cases") {
                    total += 1;
                    let label = case["label"].as_str().unwrap_or("");
                    let hex = case["hex"].as_str().expect("应有 hex");
                    let bytes: Vec<u8> = (0..hex.len())
                        .step_by(2)
                        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("非法 hex"))
                        .collect();
                    let expect = &case["expect"];
                    match crate::Decoder::new(&reg).decode(ty, &bytes, wire) {
                        Ok(got) => {
                            if &got != expect {
                                failures.push(format!(
                                    "{group} {ty} [{label}]\n      期望 {}\n      实际 {}",
                                    serde_json::to_string(expect).unwrap_or_default(),
                                    serde_json::to_string(&got).unwrap_or_default()
                                ));
                            }
                        }
                        Err(e) => failures.push(format!("{group} {ty} [{label}] 解码报错：{e}")),
                    }
                }
            }
        }
        assert!(total > 0, "没有读到任何向量");
        assert!(
            failures.is_empty(),
            "{}/{} 条向量与参考实现不一致：\n{}",
            failures.len(),
            total,
            failures.join("\n")
        );
    }

    // ---- 以下是用统一入口（Definition / decode_message / path_number）的测试 ----

    /// PoseStamped 的负载：Header（stamp 8 字节 + frame_id）+ pose（7 个 float64）
    fn pose_stamped_payload(frame_id: &str, x: f64) -> Vec<u8> {
        let mut p: Vec<u8> = Vec::new();
        p.extend(12i32.to_le_bytes());
        p.extend(345u32.to_le_bytes());
        p.extend(((frame_id.len() + 1) as u32).to_le_bytes());
        p.extend(frame_id.as_bytes());
        p.push(0);
        // position.x 对齐到 8：相对封装头之后的负载起点算（不含那 4 字节封装头）
        p.resize(p.len() + (8 - p.len() % 8) % 8, 0);
        for v in [x, 2.0, 3.0, 0.0, 0.0, 0.0, 1.0] {
            p.extend(v.to_le_bytes());
        }
        let mut buf = vec![0x00, 0x01, 0x00, 0x00];
        buf.extend(p);
        buf
    }

    #[test]
    fn registry_fills_builtin_header_when_definition_omits_it() {
        // 只给根类型的定义（有些来源不带依赖类型），ROS2 的 Header 没有 seq 字段
        let def = Definition {
            type_name: "geometry_msgs/msg/PoseStamped",
            encoding: "ros2msg",
            text: b"std_msgs/Header header\ngeometry_msgs/Pose pose\n",
        };
        let mut reg = def.registry().expect("应能构建注册表");
        for (ty, body) in [
            (
                "geometry_msgs/msg/Pose",
                "geometry_msgs/Point position\ngeometry_msgs/Quaternion orientation",
            ),
            ("geometry_msgs/msg/Point", "float64 x\nfloat64 y\nfloat64 z"),
            (
                "geometry_msgs/msg/Quaternion",
                "float64 x\nfloat64 y\nfloat64 z\nfloat64 w",
            ),
        ] {
            reg.insert(ty, body);
        }
        let v = decode_message(
            "cdr",
            &reg,
            def.type_name,
            &pose_stamped_payload("map", 1.5),
        )
        .expect("应能解码");
        assert_eq!(v["header"]["frame_id"], "map");
        assert_eq!(v["header"]["stamp"]["nanosec"], 345);
        // ROS2 的 Header 没有 seq；若误用 ROS1 的内置定义，frame_id 会错位
        assert!(v["header"].get("seq").is_none(), "{v}");
        assert_eq!(v["pose"]["position"]["x"], 1.5);
        assert_eq!(v["pose"]["orientation"]["w"], 1.0);
    }

    #[test]
    fn builtin_header_follows_definition_encoding() {
        let ros1 = Definition {
            type_name: "geometry_msgs/PoseStamped",
            encoding: "ros1msg",
            text: b"std_msgs/Header header\n",
        };
        let ros2 = Definition {
            type_name: "geometry_msgs/msg/PoseStamped",
            encoding: "ros2msg",
            text: b"std_msgs/Header header\n",
        };
        let has_seq = |d: &Definition| {
            let reg = d.registry().unwrap();
            let header = reg.get("std_msgs/Header").unwrap();
            header.fields.iter().any(|f| f.name == "seq")
        };
        assert!(has_seq(&ros1), "ROS1 的 Header 有 seq");
        assert!(!has_seq(&ros2), "ROS2 的 Header 没有 seq");
    }

    #[test]
    fn registry_is_none_for_unsupported_definition_encoding() {
        let def = Definition {
            type_name: "geometry_msgs/msg/Pose",
            encoding: "ros2idl",
            text: b"module geometry_msgs { struct Pose { ... } };",
        };
        assert!(def.registry().is_none());
    }

    #[test]
    fn wire_follows_message_encoding() {
        assert_eq!(wire_of("cdr"), Some(crate::Wire::Cdr));
        assert_eq!(wire_of("ros1"), Some(crate::Wire::Ros1));
        assert_eq!(wire_of("json"), None);
        assert_eq!(wire_of("protobuf"), None);
    }

    #[test]
    fn path_number_walks_object_keys_and_array_indexes() {
        let v: serde_json::Value = serde_json::from_str(
            r#"{"pose":{"position":{"x":1.5}},"ranges":[10.0,20.0,30.0],"name":"n"}"#,
        )
        .unwrap();
        assert_eq!(path_number(&v, "pose.position.x"), Some(1.5));
        assert_eq!(path_number(&v, "ranges.2"), Some(30.0));
        assert_eq!(path_number(&v, "ranges.3"), None, "下标越界");
        assert_eq!(path_number(&v, "name"), None, "不是数");
        assert_eq!(path_number(&v, "pose.missing.x"), None);
    }
}

/// R10：已知偏差表里 1 / 2 / 3 的复现向量——按 schema 编码端到端解码。
#[cfg(test)]
mod r10_vectors {
    use super::{decode_message, path_number, Definition};

    fn decode(
        encoding: &str,
        type_name: &str,
        text: &str,
        data: &[u8],
    ) -> Option<serde_json::Value> {
        let def = Definition {
            type_name,
            encoding,
            text: text.as_bytes(),
        };
        // schema 编码是 ros1msg / ros2msg；消息的线格式跟着走（ROS1 序列化 / CDR）
        let wire_encoding = if encoding == "ros1msg" { "ros1" } else { "cdr" };
        decode_message(wire_encoding, &def.registry()?, type_name, data)
    }

    #[test]
    fn r10_1_byte_is_unsigned_in_ros2_and_signed_in_ros1() {
        // 同一个 0xFF：ROS2 的 byte 是 uint8 的别名，ROS1 的是 int8
        let d = Definition {
            type_name: "t/Level",
            encoding: "ros2msg",
            text: b"byte level\n",
        };
        let v = decode_message(
            "cdr",
            &d.registry().unwrap(),
            "t/Level",
            &[0, 1, 0, 0, 0xFF],
        )
        .unwrap();
        assert_eq!(path_number(&v, "level"), Some(255.0));
        let d = Definition {
            type_name: "t/Level",
            encoding: "ros1msg",
            text: b"byte level\nchar grade\n",
        };
        let v = decode_message("ros1", &d.registry().unwrap(), "t/Level", &[0xFF, 0xFE]).unwrap();
        assert_eq!(path_number(&v, "level"), Some(-1.0));
        assert_eq!(path_number(&v, "grade"), Some(254.0), "char 两边都是 uint8");
    }

    #[test]
    fn r10_2_constant_with_spaces_around_the_equals_is_not_a_field() {
        // `int32 X = 5` 原先被当成一个叫 X 的 int32 字段：level 读到的是错位后的字节
        let text = "int32 X = 5\nint8 level\nstring<=32 label\n";
        let v = decode(
            "ros2msg",
            "t/T",
            text,
            &[0, 1, 0, 0, 7, 0, 0, 0, 4, 0, 0, 0, b'a', b'b', b'c', b'd'],
        )
        .unwrap();
        assert_eq!(v, serde_json::json!({"level": 7, "label": "abcd"}));
    }

    #[test]
    fn r10_3_same_short_name_in_two_packages_resolves_by_package() {
        // a/Pose 一个分量、b/Pose 两个分量；b/T 两样都用到，其中 own 只写了短名
        let text = "a/Pose p\nPose own\n\
            ================================================================================\n\
            MSG: a/Pose\nfloat64 x\n\
            ================================================================================\n\
            MSG: b/Pose\nfloat64 x\nfloat64 y\n";
        let data: Vec<u8> = [1.0f64, 2.0, 3.0]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let v = decode("ros1msg", "b/T", text, &data).unwrap();
        assert_eq!(path_number(&v, "p.x"), Some(1.0));
        assert_eq!(path_number(&v, "own.x"), Some(2.0));
        assert_eq!(path_number(&v, "own.y"), Some(3.0));
    }

    #[test]
    fn r10_3_ambiguous_short_name_is_an_error_not_a_guess() {
        // 第三个包只写了 Pose，而 a、b 都有：原先按后插入的那个悄悄解，现在报错
        let text = "Pose p\n\
            ================================================================================\n\
            MSG: a/Pose\nfloat64 x\n\
            ================================================================================\n\
            MSG: b/Pose\nfloat64 x\nfloat64 y\n";
        let data: Vec<u8> = [1.0f64].iter().flat_map(|v| v.to_le_bytes()).collect();
        assert!(decode("ros1msg", "c/T", text, &data).is_none());
    }
}

/// R10-6：非有限浮点（inf / nan）不再变成 null。
#[cfg(test)]
mod r10_non_finite {
    use super::{decode_message, path_number, value_number, Definition};

    /// 一条只有两个字段的消息的 CDR（小端）：封装头 4 字节、float32 angle_min、
    /// float32[] ranges（u32 长度 + 元素）。都在 4 字节对齐上，不用填充。
    fn laser_scan(ranges: &[f32]) -> Vec<u8> {
        let mut b = vec![0u8, 1, 0, 0];
        b.extend(0.0f32.to_le_bytes());
        b.extend((ranges.len() as u32).to_le_bytes());
        for v in ranges {
            b.extend(v.to_le_bytes());
        }
        b
    }

    #[test]
    fn inf_and_nan_decode_to_marked_strings_not_null() {
        let d = Definition {
            type_name: "sensor_msgs/msg/LaserScan",
            encoding: "ros2msg",
            text: b"float32 angle_min\nfloat32[] ranges\n",
        };
        let reg = d.registry().unwrap();
        let v = decode_message(
            "cdr",
            &reg,
            "sensor_msgs/msg/LaserScan",
            &laser_scan(&[f32::INFINITY, f32::NAN, 1.5, f32::NEG_INFINITY]),
        )
        .unwrap();
        let ranges = v["ranges"].as_array().unwrap();
        assert_eq!(ranges[0], serde_json::json!("inf"));
        assert_eq!(ranges[1], serde_json::json!("nan"));
        assert_eq!(ranges[2], serde_json::json!(1.5));
        assert_eq!(ranges[3], serde_json::json!("-inf"));
        assert_eq!(v["angle_min"], serde_json::json!(0.0), "有限的小数照常是数");
    }

    #[test]
    fn path_number_reads_them_back() {
        // 激光扫描的 ranges.0 = inf 是常态（这个方向没打到东西）：路径还在，值是 inf
        let v: serde_json::Value =
            serde_json::from_str(r#"{"ranges":["inf","nan",1.5],"s":"x","n":null}"#).unwrap();
        assert_eq!(path_number(&v, "ranges.0"), Some(f64::INFINITY));
        assert!(path_number(&v, "ranges.1").unwrap().is_nan());
        assert_eq!(path_number(&v, "ranges.2"), Some(1.5));
        assert_eq!(path_number(&v, "ranges.3"), None);
        assert_eq!(value_number(&v["s"]), None, "别的字符串不是数");
        assert_eq!(value_number(&v["n"]), None, "null 仍然是没有值");
    }
}

#[cfg(any(not(target_arch = "wasm32"), feature = "exact-wasm"))]
#[path = "message_exact.rs"]
mod exact;
