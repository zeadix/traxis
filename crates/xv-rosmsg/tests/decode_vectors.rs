//! 消息解码回归：向量由 tests/ros/scripts/gen_decode_vectors.py 用 rosbags 生成
//! （与 rclcpp / Fast-CDR 逐字节一致，可当作标准答案）。
//!
//! 三组：小端 CDR（ROS2 默认）、大端 CDR、ROS1 序列化。覆盖 8 字节类型的对齐
//! （封装头不是 8 的倍数，对齐相对负载起点算）、嵌套结构、嵌套结构数组、各基础
//! 类型的变长与定长数组、字符串后面的对齐填充、bool/byte 后面紧跟其它字段。
//! 每条向量把解码结果与参考实现逐字段比较。

use serde_json::Value;
use xv_rosmsg::{Decoder, TypeRegistry, Wire};

fn unhex(s: &str) -> Vec<u8> {
    assert!(s.len().is_multiple_of(2), "hex 长度应为偶数");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("非法 hex"))
        .collect()
}

fn run_group(doc: &Value, name: &str, wire: Wire, total: &mut usize, failures: &mut Vec<String>) {
    let group = &doc[name];
    for msg in group["messages"]
        .as_array()
        .unwrap_or_else(|| panic!("应有 {name}.messages 数组"))
    {
        let ty = msg["type"].as_str().expect("应有 type");
        let mut reg = TypeRegistry::new();
        for d in msg["definitions"].as_array().expect("应有 definitions") {
            reg.insert(
                d[0].as_str().expect("类型名"),
                d[1].as_str().expect("定义文本"),
            );
        }
        for case in msg["cases"].as_array().expect("应有 cases") {
            *total += 1;
            let label = case["label"].as_str().unwrap_or("");
            let bytes = unhex(case["hex"].as_str().expect("应有 hex"));
            let expect = &case["expect"];
            match Decoder::new(&reg).decode(ty, &bytes, wire) {
                Ok(got) => {
                    if &got != expect {
                        failures.push(format!(
                            "{name} {ty} [{label}]\n      期望 {}\n      实际 {}",
                            serde_json::to_string(expect).unwrap_or_default(),
                            serde_json::to_string(&got).unwrap_or_default()
                        ));
                    }
                }
                Err(e) => failures.push(format!("{name} {ty} [{label}] 解码报错：{e}")),
            }
        }
    }
}

#[test]
fn decode_matches_reference_for_all_wires() {
    let doc: Value = serde_json::from_str(include_str!("fixtures/decode_vectors.json"))
        .expect("向量文件应为合法 JSON");

    let mut total = 0;
    let mut failures = Vec::new();
    run_group(&doc, "cdr_le", Wire::Cdr, &mut total, &mut failures);
    run_group(&doc, "cdr_be", Wire::Cdr, &mut total, &mut failures);
    run_group(&doc, "ros1", Wire::Ros1, &mut total, &mut failures);

    assert!(total > 0, "没有读到任何向量");
    assert!(
        failures.is_empty(),
        "{}/{} 条向量与参考实现不一致：\n{}",
        failures.len(),
        total,
        failures.join("\n")
    );
}
