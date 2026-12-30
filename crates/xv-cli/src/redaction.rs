//! Explicit JSON field allowlists for MCAP export. Undefined fields, source
//! schemas and all metadata are omitted from the published copy.
use serde::de::{self, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

const MAX_POLICY_BYTES: u64 = 1024 * 1024;
const MAX_POINTER_BYTES: usize = 1024;
const MAX_DEPTH: usize = 32;

enum Rule {
    Fields(BTreeMap<String, Rule>),
    Keep(usize),
}

impl Rule {
    fn insert(&mut self, path: &[String], index: usize) -> Result<(), &'static str> {
        let Self::Fields(fields) = self else {
            return Err("不能同时保留父级字段及其子字段");
        };
        let Some((name, rest)) = path.split_first() else {
            if !fields.is_empty() {
                return Err("不能同时保留父级字段及其子字段");
            }
            *self = Self::Keep(index);
            return Ok(());
        };
        let rule = fields
            .entry(name.clone())
            .or_insert_with(|| Self::Fields(BTreeMap::new()));
        if rest.is_empty() && matches!(rule, Self::Keep(_)) {
            return Err("字段路径重复");
        }
        rule.insert(rest, index)
    }

    fn project<'a>(
        &'a self,
        raw: &'a RawValue,
        seen: &mut [bool],
    ) -> Result<Option<Projection<'a>>, serde_json::Error> {
        let keys = match self {
            Self::Keep(i) => {
                seen[*i] = true;
                return Ok(Some(Projection::Kept(raw)));
            }
            Self::Fields(keys) => keys,
        };
        match raw.get().as_bytes().first() {
            Some(b'{') => {
                let members: UniqueMap<&RawValue> = serde_json::from_str(raw.get())?;
                let mut projected = BTreeMap::new();
                for (key, rule) in keys {
                    if let Some(member) = members.0.get(key) {
                        if let Some(value) = rule.project(member, seen)? {
                            projected.insert(key.as_str(), value);
                        }
                    }
                }
                Ok((!projected.is_empty()).then_some(Projection::Object(projected)))
            }
            Some(b'[') => {
                let Some(each) = keys.get("*") else {
                    return Ok(None);
                };
                let values: Vec<&RawValue> = serde_json::from_str(raw.get())?;
                let projected = values
                    .into_iter()
                    .map(|value| each.project(value, seen))
                    .collect::<Result<_, _>>()?;
                Ok(Some(Projection::Array(projected)))
            }
            // An optional member can be absent, null or the wrong type for
            // a nested path. None of its original value is copied.
            _ => Ok(None),
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum Projection<'a> {
    Kept(&'a RawValue),
    Object(BTreeMap<&'a str, Projection<'a>>),
    Array(Vec<Option<Projection<'a>>>),
}

/// JSON readers can disagree on duplicate keys. Reject them in the policy
/// and in message objects inspected while applying a rule.
struct UniqueMap<V>(BTreeMap<String, V>);

impl<'de, V: Deserialize<'de>> Deserialize<'de> for UniqueMap<V> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct MapVisitor<V>(std::marker::PhantomData<V>);
        impl<'de, V: Deserialize<'de>> Visitor<'de> for MapVisitor<V> {
            type Value = UniqueMap<V>;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a JSON object with unique keys")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut access: M) -> Result<Self::Value, M::Error> {
                let mut map = BTreeMap::new();
                while let Some((key, value)) = access.next_entry()? {
                    if map.insert(key, value).is_some() {
                        return Err(de::Error::custom("duplicate key"));
                    }
                }
                Ok(UniqueMap(map))
            }
        }
        deserializer.deserialize_map(MapVisitor(std::marker::PhantomData))
    }
}

fn pointer(path: &str) -> Result<Vec<String>, &'static str> {
    if path.len() > MAX_POINTER_BYTES {
        return Err("字段路径太长");
    }
    let rest = path.strip_prefix('/').ok_or("字段路径必须以 / 开头")?;
    let mut decoded = Vec::new();
    for token in rest.split('/') {
        if decoded.len() >= MAX_DEPTH {
            return Err("字段路径嵌套太深");
        }
        let mut chars = token.chars();
        let mut key = String::new();
        while let Some(ch) = chars.next() {
            key.push(if ch == '~' {
                match chars.next() {
                    Some('0') => '~',
                    Some('1') => '/',
                    _ => return Err("JSON Pointer 仅支持 ~0 和 ~1 转义"),
                }
            } else {
                ch
            });
        }
        decoded.push(key);
    }
    Ok(decoded)
}

struct Topic {
    rule: Rule,
    paths: Vec<String>,
    seen: Vec<bool>,
}

pub struct Redaction(BTreeMap<String, Topic>);

impl Redaction {
    pub fn read(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| format!("无法打开 JSON 脱敏策略：{e}"))?;
        let mut bytes = Vec::new();
        file.take(MAX_POLICY_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_POLICY_BYTES {
            return Err("JSON 脱敏策略不能超过 1 MiB".into());
        }
        Self::parse(&bytes)
    }

    fn parse(bytes: &[u8]) -> Result<Self, String> {
        let UniqueMap(map): UniqueMap<Vec<String>> =
            serde_json::from_slice(bytes).map_err(|e| format!("JSON 脱敏策略无效：{e}"))?;
        if map.is_empty() {
            return Err("JSON 脱敏策略至少需要一个话题".into());
        }
        let mut topics = BTreeMap::new();
        for (topic, paths) in map {
            if topic.is_empty() || paths.is_empty() {
                return Err("JSON 脱敏策略要求非空的话题名称和字段列表".into());
            }
            let mut rule = Rule::Fields(BTreeMap::new());
            for (i, path) in paths.iter().enumerate() {
                let tokens =
                    pointer(path).map_err(|e| format!("话题 {topic}，字段 {path}：{e}"))?;
                rule.insert(&tokens, i)
                    .map_err(|e| format!("话题 {topic}，字段 {path}：{e}"))?;
            }
            let seen = vec![false; paths.len()];
            topics.insert(topic, Topic { rule, paths, seen });
        }
        Ok(Self(topics))
    }

    pub fn topics(&self) -> impl Iterator<Item = &str> {
        self.0.keys().map(String::as_str)
    }

    pub fn includes(&self, topic: &str) -> bool {
        self.0.contains_key(topic)
    }

    pub fn redact(&mut self, topic: &str, bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
        let topic = self.0.get_mut(topic).ok_or("该话题没有 JSON 脱敏策略")?;
        let raw: &RawValue = serde_json::from_slice(bytes).map_err(|_| "消息不是有效的 JSON")?;
        let fallback = match raw.get().as_bytes().first() {
            Some(b'{') => Projection::Object(BTreeMap::new()),
            Some(b'[') => Projection::Array(Vec::new()),
            _ => return Err("JSON 消息根节点必须为对象或数组"),
        };
        // RawValue preserves large integers and precise decimal values.
        let content = topic
            .rule
            .project(raw, &mut topic.seen)
            .map_err(|_| "待筛选的 JSON 对象无效或包含重复字段")?
            .unwrap_or(fallback);
        serde_json::to_vec(&content).map_err(|_| "无法写出筛选后的 JSON 消息")
    }

    pub fn verify(&self) -> Result<(), String> {
        for (name, topic) in &self.0 {
            if let Some(i) = topic.seen.iter().position(|seen| !seen) {
                return Err(format!(
                    "导出时间窗内从未找到话题 {name} 的字段 {}",
                    topic.paths[i]
                ));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::Redaction;

    #[test]
    fn keeps_exact_values_and_preserves_array_positions() {
        let mut plan =
            Redaction::parse(br#"{"/s":["/a~1b/~0time","/items/*/id","/decimal"]}"#).unwrap();
        assert!(plan.verify().is_err());
        let out = plan
            .redact(
                "/s",
                br#"{"a/b":{"~time":1844674407370955161666,"secret":9},"items":[{"id":2,"secret":8},{"secret":99}],"decimal":1.1234567890123456789}"#,
            )
            .unwrap();
        assert_eq!(
            out,
            br#"{"a/b":{"~time":1844674407370955161666},"decimal":1.1234567890123456789,"items":[{"id":2},null]}"#,
        );
        assert!(plan.verify().is_ok());
        assert_eq!(plan.redact("/s", b"{}").unwrap(), b"{}");
    }

    #[test]
    fn rejects_ambiguous_rules_and_messages() {
        for policy in [
            br#"{}"#.as_slice(),
            br#"{"/s":["/a"],"/s":["/b"]}"#,
            br#"{"/s":["/a","/a"]}"#,
            br#"{"/s":["/a","/a/b"]}"#,
            br#"{"/s":["/a/b","/a"]}"#,
            br#"{"/s":[""]}"#,
            br#"{"/s":["/a~x"]}"#,
        ] {
            assert!(Redaction::parse(policy).is_err());
        }
        let mut plan = Redaction::parse(br#"{"/s":["/a/b"]}"#).unwrap();
        assert!(plan.redact("/s", br#"{"a":{"b":1,"b":2}}"#).is_err());
        assert!(plan.redact("/s", br#"{"a":"missing quote}"#).is_err());
        assert!(plan.redact("/s", b"3").is_err());
        assert!(plan.verify().is_err());
    }
}
