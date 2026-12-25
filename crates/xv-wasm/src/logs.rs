//! 日志面板的一行：从一条消息里取「级别」和「正文」。
//!
//! 认得的形状：
//! - JSON 对象：级别取 `level` / `severity` / `log_level`（字符串或数字），正文取 `msg` / `message` / `text`；
//! - ROS 2 `rcl_interfaces/msg/Log`、ROS 1 `rosgraph_msgs/Log`：按消息定义解码后取 level、name、msg；
//! - protobuf `foxglove.Log`：按字段号取 level（2）、message（3）、name（4）。
//!
//! 其余消息原样给：正文是原始字节里的可见字符（最多 240 个），级别留空，前端再按关键字猜。

/// 一条日志。级别是 debug / info / warn / error / fatal 之一；认不出来是 None。
#[derive(Debug, PartialEq, Eq)]
pub struct LogLine {
    pub level: Option<&'static str>,
    pub text: String,
}

pub const MAX_TEXT_CHARS: usize = 240;
pub const ROS_LOG_TYPES: [&str; 2] = ["rcl_interfaces/msg/Log", "rosgraph_msgs/Log"];
pub const FOXGLOVE_LOG: &str = "foxglove.Log";

/// 原始字节里的可见字符（去掉控制字符，最多 240 个）。
pub fn visible_text(data: &[u8]) -> String {
    String::from_utf8_lossy(data)
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_TEXT_CHARS)
        .collect()
}

fn clip(text: String) -> String {
    text.chars().take(MAX_TEXT_CHARS).collect()
}

fn plain(level: Option<&'static str>, text: String) -> LogLine {
    LogLine {
        level,
        text: clip(text),
    }
}

/// ROS 2（10 / 20 / 30 / 40 / 50，与 Python logging 相同）和 ROS 1 早年的常量（1 / 2 / 4 / 8 / 16）。
fn ros_level(n: u64) -> Option<&'static str> {
    match n {
        1 | 10 => Some("debug"),
        2 | 20 => Some("info"),
        4 | 30 => Some("warn"),
        8 | 40 => Some("error"),
        16 | 50 => Some("fatal"),
        _ => None,
    }
}

/// foxglove.Log 的枚举：1 DEBUG / 2 INFO / 3 WARNING / 4 ERROR / 5 FATAL。
fn foxglove_level(n: u64) -> Option<&'static str> {
    match n {
        1 => Some("debug"),
        2 => Some("info"),
        3 => Some("warn"),
        4 => Some("error"),
        5 => Some("fatal"),
        _ => None,
    }
}

/// JSON 里的数字级别：只认 ROS 2 / Python logging 的那套（10 的倍数），别的数字各系统含义不一，不猜。
fn json_number_level(n: u64) -> Option<&'static str> {
    match n {
        10 => Some("debug"),
        20 => Some("info"),
        30 => Some("warn"),
        40 => Some("error"),
        50 => Some("fatal"),
        _ => None,
    }
}

/// 字符串级别：不区分大小写，按开头认（WARN、Warning、warning、ERR、ERROR、FATAL、CRITICAL……）。
pub fn level_name(raw: &str) -> Option<&'static str> {
    let s = raw.trim().to_ascii_lowercase();
    match s.as_str() {
        s if s.starts_with("deb") || s.starts_with("tra") || s.starts_with("ver") => Some("debug"),
        s if s.starts_with("inf") => Some("info"),
        s if s.starts_with("war") => Some("warn"),
        s if s.starts_with("err")
            || s.starts_with("cri")
            || s.starts_with("fat")
            || s.starts_with("ema")
            || s.starts_with("eme")
            || s.starts_with("ale")
            || s.starts_with("sea") =>
        {
            Some("error")
        }
        _ => None,
    }
}

fn level_of_value(v: &serde_json::Value) -> Option<&'static str> {
    match v {
        serde_json::Value::String(s) => level_name(s),
        serde_json::Value::Number(n) => n.as_u64().and_then(json_number_level),
        _ => None,
    }
}

fn first_str<'a>(
    obj: &'a serde_json::Map<String, serde_json::Value>,
    keys: &[&str],
) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| obj.get(*k))
        .and_then(|v| v.as_str())
}

/// JSON 消息。有级别字段或正文字段才算日志；正文取不到时退回整条消息。
pub fn json_line(data: &[u8]) -> Option<LogLine> {
    let v: serde_json::Value = serde_json::from_slice(data).ok()?;
    let obj = v.as_object()?;
    let level = ["level", "severity", "log_level"]
        .iter()
        .find_map(|k| obj.get(*k))
        .and_then(level_of_value);
    let text = first_str(obj, &["msg", "message", "text"]).map(str::to_owned);
    match (level, text) {
        (None, None) => None,
        (level, text) => Some(plain(level, text.unwrap_or_else(|| visible_text(data)))),
    }
}

/// 按定义解码后的 ROS 日志消息（`rcl_interfaces/msg/Log`、`rosgraph_msgs/Log`）。正文 `[name] msg`。
pub fn ros_log_line(value: &serde_json::Value) -> Option<LogLine> {
    let msg = value.get("msg")?.as_str()?;
    let level = match value.get("level") {
        Some(serde_json::Value::String(s)) => s.parse::<u64>().ok().and_then(ros_level),
        Some(serde_json::Value::Number(n)) => n.as_u64().and_then(ros_level),
        _ => None,
    };
    let name = value
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or_default();
    Some(plain(level, with_name(name, msg)))
}

/// `[name] msg`；没有名字就是 `msg`。
fn with_name(name: &str, msg: &str) -> String {
    if name.is_empty() {
        return msg.to_owned();
    }
    let mut text = String::with_capacity(name.len() + msg.len() + 4);
    text.push('[');
    text.push_str(name);
    text.push_str("] ");
    text.push_str(msg);
    text
}

/// `foxglove.Log`：1 timestamp / 2 level / 3 message / 4 name / 5 file / 6 line。正文 `[name] message`。
pub fn foxglove_log_line(data: &[u8]) -> Option<LogLine> {
    let mut level = None;
    let mut message: Option<String> = None;
    let mut name: Option<String> = None;
    let mut pos = 0usize;
    while pos < data.len() {
        let key = crate::pb::varint(data, &mut pos).ok()?;
        let (field, wire_type) = ((key >> 3) as u32, (key & 7) as u8);
        match (field, wire_type) {
            (2, 0) => level = foxglove_level(crate::pb::varint(data, &mut pos).ok()?),
            (3, 2) => message = Some(read_bytes(data, &mut pos)?),
            (4, 2) => name = Some(read_bytes(data, &mut pos)?),
            _ => crate::pb::skip_field(data, &mut pos, wire_type).ok()?,
        }
    }
    Some(plain(
        level,
        with_name(name.as_deref().unwrap_or_default(), &message?),
    ))
}

/// 长度前缀的一个字段；越界返回 None（整条消息当解不出来）。
fn read_bytes(data: &[u8], pos: &mut usize) -> Option<String> {
    let len = crate::pb::varint(data, pos).ok()? as usize;
    let end = pos.checked_add(len).filter(|end| *end <= data.len())?;
    let text = String::from_utf8_lossy(&data[*pos..end]).into_owned();
    *pos = end;
    Some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn line(level: Option<&'static str>, text: &str) -> LogLine {
        LogLine {
            level,
            text: text.to_owned(),
        }
    }

    #[test]
    fn json_fields() {
        assert_eq!(
            json_line(br#"{"level":"WARN","msg":"slow down","code":7}"#),
            Some(line(Some("warn"), "slow down"))
        );
        assert_eq!(
            json_line(br#"{"severity":"Error","message":"disk full"}"#),
            Some(line(Some("error"), "disk full"))
        );
        assert_eq!(
            json_line(br#"{"log_level":30,"text":"x"}"#),
            Some(line(Some("warn"), "x"))
        );
        // 认不出的级别数字与名字：级别留空，正文照给
        assert_eq!(
            json_line(br#"{"level":3,"msg":"y"}"#),
            Some(line(None, "y"))
        );
        assert_eq!(
            json_line(br#"{"level":"weird","msg":"y"}"#),
            Some(line(None, "y"))
        );
        // 只有级别字段：正文退回整条消息
        assert_eq!(
            json_line(br#"{"level":"info","a":1}"#),
            Some(line(Some("info"), r#"{"level":"info","a":1}"#))
        );
        // 既没有级别也没有正文、或者不是对象：不算日志
        assert_eq!(json_line(br#"{"x":1}"#), None);
        assert_eq!(json_line(br#"[1,2]"#), None);
        assert_eq!(json_line(b"not json"), None);
        // 正文不是字符串：退回整条消息
        let nested = r#"{"level":"info","message":{"a":1}}"#;
        assert_eq!(
            json_line(nested.as_bytes()),
            Some(line(Some("info"), nested))
        );
    }

    #[test]
    fn level_names() {
        assert_eq!(level_name("DEBUG"), Some("debug"));
        assert_eq!(level_name("Trace"), Some("debug"));
        assert_eq!(level_name(" info"), Some("info"));
        assert_eq!(level_name("WARNING"), Some("warn"));
        assert_eq!(level_name("ERR"), Some("error"));
        assert_eq!(level_name("fatal"), Some("error"));
        assert_eq!(level_name("CRITICAL"), Some("error"));
        assert_eq!(level_name("notice"), None);
    }

    #[test]
    fn ros_logs() {
        assert_eq!(
            ros_log_line(
                &json!({"level": 20, "name": "planner", "msg": "tick", "file": "a.cpp", "line": 3})
            ),
            Some(line(Some("info"), "[planner] tick"))
        );
        assert_eq!(
            ros_log_line(&json!({"level": 40, "name": "lidar", "msg": "no returns"})),
            Some(line(Some("error"), "[lidar] no returns"))
        );
        assert_eq!(
            ros_log_line(&json!({"level": 50, "name": "", "msg": "boom"})),
            Some(line(Some("fatal"), "boom"))
        );
        // ROS 1 早年的常量
        assert_eq!(
            ros_log_line(&json!({"header": {}, "level": 4, "name": "n", "msg": "m"})),
            Some(line(Some("warn"), "[n] m"))
        );
        // 不是日志消息
        assert_eq!(ros_log_line(&json!({"x": 1})), None);
    }

    #[test]
    fn foxglove_log() {
        // level=WARNING(3), message="hello", name="node", line=6, file="a.rs"
        let msg = [
            vec![0x10, 0x03],
            vec![0x1a, 0x05],
            b"hello".to_vec(),
            vec![0x22, 0x04],
            b"node".to_vec(),
            vec![0x30, 0x06],
            vec![0x2a, 0x04],
            b"a.rs".to_vec(),
        ]
        .concat();
        assert_eq!(
            foxglove_log_line(&msg),
            Some(line(Some("warn"), "[node] hello"))
        );
        // 没有 message 字段：不算
        assert_eq!(
            foxglove_log_line(&[0x10, 0x02, 0x22, 0x04, b'n', b'o', b'd', b'e']),
            None
        );
        // 长度越界：解不出来，不崩
        assert_eq!(foxglove_log_line(&[0x1a, 0x40, b'a']), None);
    }

    #[test]
    fn visible() {
        assert_eq!(visible_text(b"abc\x00\x01def\n"), "abcdef");
        assert_eq!(visible_text(&[0xff, b'a']).chars().count(), 2);
        assert_eq!(
            visible_text(&vec![b'x'; 1000]).chars().count(),
            MAX_TEXT_CHARS
        );
    }
}
