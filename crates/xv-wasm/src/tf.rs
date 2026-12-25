//! TF 树求值：FrameTransform JSON（多形状兼容）→ 树 → 相对 fixed frame 的 mat4。
//!
//! 兼容消息形状：
//! 1. 语料扁平形：{parent_frame_id, child_frame_id, translation:{x,y,z}, rotation:{x,y,z,w}}；
//! 2. foxglove.FrameTransforms：{frameTransforms: [ ... ]}；
//! 3. ROS tfMessage：{transforms: [{header:{frame_id}, child_frame_id, transform:{translation, rotation}}]}；
//! 4. foxglove.FrameTransform：{parent:{frame_id}, child:{frame_id}, ...}。
//!
//! 语义：边 (parent, child) 的变换把 child 系坐标映射到 parent 系（p_parent = E * p_child）。
//! 求值输出列主序 mat4（与 renderer.ts 的 mat4 约定一致），可直接喂 GPU 侧组合。

use serde_json::Value;
use std::collections::{BTreeSet, HashMap};

#[derive(Clone, Debug)]
pub struct TfEdge {
    pub parent: String,
    pub child: String,
    pub translation: [f64; 3],
    /// xyzw
    pub rotation: [f64; 4],
    pub log_time_ns: u64,
}

/// 从一条消息 JSON 提取全部变换边（包装形返回多条，单条形返回一条）。
pub fn parse_frame_transforms(v: &Value, log_time_ns: u64, out: &mut Vec<TfEdge>) {
    // 包装形：{frameTransforms: [...]} 或 {transforms: [...]}
    for wrap in ["frameTransforms", "transforms"] {
        if let Some(arr) = v.get(wrap).and_then(Value::as_array) {
            for item in arr {
                if let Some(e) = parse_single(item, log_time_ns) {
                    out.push(e);
                }
            }
            return;
        }
    }
    if let Some(e) = parse_single(v, log_time_ns) {
        out.push(e);
    }
}

fn as_frame_id(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) => Some(s.clone()),
        Value::Object(o) => o.get("frame_id").and_then(Value::as_str).map(String::from),
        _ => None,
    }
}

fn vec3(v: Option<&Value>) -> [f64; 3] {
    let t = match v {
        Some(Value::Object(o)) => o,
        _ => return [0.0; 3],
    };
    [f(t, "x"), f(t, "y"), f(t, "z")]
}
fn quat(v: Option<&Value>) -> [f64; 4] {
    let t = match v {
        Some(Value::Object(o)) => o,
        _ => return [0.0, 0.0, 0.0, 1.0],
    };
    [f(t, "x"), f(t, "y"), f(t, "z"), f(t, "w")]
}
fn f(o: &serde_json::Map<String, Value>, k: &str) -> f64 {
    o.get(k).and_then(Value::as_f64).unwrap_or(0.0)
}

fn parse_single(v: &Value, log_time_ns: u64) -> Option<TfEdge> {
    let obj = v.as_object()?;
    // parent：parent_frame_id | parent(string/{frame_id}) | header.frame_id
    let parent = as_frame_id(obj.get("parent_frame_id"))
        .or_else(|| as_frame_id(obj.get("parent")))
        .or_else(|| as_frame_id(obj.get("header").and_then(|h| h.get("frame_id"))))?;
    let child = as_frame_id(obj.get("child_frame_id")).or_else(|| as_frame_id(obj.get("child")))?;
    // translation/rotation 可在顶层或 transform 包装内
    let tr = obj.get("transform").unwrap_or(v);
    Some(TfEdge {
        parent,
        child,
        translation: vec3(tr.get("translation")),
        rotation: quat(tr.get("rotation")),
        log_time_ns,
    })
}

/// TF 树：每个 child 只保留一条边（同 child 新 logTime 覆盖旧的）。
#[derive(Default)]
pub struct TfTree {
    edges: HashMap<String, TfEdge>,
}

/// `TfTree::evaluate` 的结果：(fixedFrame, {frame: mat4}, 警告列表)。
pub type TfPoses = (String, HashMap<String, [f64; 16]>, Vec<String>);

impl TfTree {
    pub fn new() -> Self {
        Self::default()
    }

    /// 测试用：直接给一条现成的 TfEdge。取数路径走 insert_ref（先判断再克隆帧名）。
    #[cfg(test)]
    pub fn insert(&mut self, e: TfEdge) -> bool {
        self.insert_ref(
            &e.parent,
            &e.child,
            e.translation,
            e.rotation,
            e.log_time_ns,
        )
    }

    /// 插入一条边：同一个 child 只保留 logTime 最新的一条。
    /// 先判断这条边会不会被采纳，不会就不克隆帧名——快照每次要合并成千上万条缓存边，
    /// 其中绝大多数会被更新的那条盖掉。返回是否写入了。
    pub fn insert_ref(
        &mut self,
        parent: &str,
        child: &str,
        translation: [f64; 3],
        rotation: [f64; 4],
        log_time_ns: u64,
    ) -> bool {
        match self.edges.get(child) {
            Some(old) if old.log_time_ns > log_time_ns => false,
            _ => {
                self.edges.insert(
                    child.to_string(),
                    TfEdge {
                        parent: parent.to_string(),
                        child: child.to_string(),
                        translation,
                        rotation,
                        log_time_ns,
                    },
                );
                true
            }
        }
    }

    pub fn is_empty(&self) -> bool {
        self.edges.is_empty()
    }

    /// 全部帧名（含根）。
    pub fn frame_names(&self) -> BTreeSet<String> {
        let mut names = BTreeSet::new();
        for e in self.edges.values() {
            names.insert(e.parent.clone());
            names.insert(e.child.clone());
        }
        names
    }

    /// frame → 父链上的直接边。
    fn edge_of(&self, frame: &str) -> Option<&TfEdge> {
        self.edges.get(frame)
    }

    /// frame 的父帧（根帧返回 None）。
    pub fn parent_of(&self, frame: &str) -> Option<&str> {
        self.edges.get(frame).map(|e| e.parent.as_str())
    }

    /// frame 边的 logTime（根帧返回 None）。
    pub fn stamp_of(&self, frame: &str) -> Option<u64> {
        self.edges.get(frame).map(|e| e.log_time_ns)
    }

    /// frame → root 的变换（p_root = M * p_frame）。frame 为根时返回单位阵；环返回错误。
    fn to_root(&self, frame: &str) -> Result<[f64; 16], String> {
        let mut m = MAT4_ID;
        let mut cur = frame.to_string();
        // 链长超过帧数必然有环
        let max_steps = self.frame_names().len() + 1;
        let mut steps = 0;
        loop {
            if !self.edges.contains_key(&cur) {
                return Ok(m); // cur 即根
            }
            let e = self.edge_of(&cur).expect("边存在性已检查");
            m = mat4_mul(&edge_mat4(e), &m);
            cur = e.parent.clone();
            steps += 1;
            if steps > max_steps {
                return Err(format!("帧 {frame} 上溯检测到环"));
            }
        }
    }

    /// 求全部帧相对 fixed 的 mat4。fixed 为空 = 自动取根（多根时取字典序最小并在错误中提示）。
    pub fn evaluate(&self, fixed: &str) -> Result<TfPoses, String> {
        if self.edges.is_empty() {
            return Err("TF 树为空".into());
        }
        // 根 = 未作为 child 出现的帧
        let mut roots: Vec<String> = self
            .frame_names()
            .into_iter()
            .filter(|f| !self.edges.contains_key(f))
            .collect();
        roots.sort();
        let mut warnings = Vec::new();
        let fixed_frame = if fixed.is_empty() {
            if roots.len() > 1 {
                warnings.push(format!("检测到多个根 {roots:?}，取 {}", roots[0]));
            }
            roots.first().cloned().ok_or("无根帧")?
        } else {
            if !self.frame_names().contains(fixed) {
                return Err(format!("fixed frame {fixed} 不在 TF 树中"));
            }
            fixed.to_string()
        };
        // fixed → root（fixed 是根时为单位阵）
        let fixed_to_root = if fixed_frame == roots_first(&roots, &fixed_frame) {
            MAT4_ID
        } else {
            self.to_root(&fixed_frame)?
        };
        let inv_fixed = rigid_inverse(&fixed_to_root);

        let mut out = HashMap::new();
        for frame in self.frame_names() {
            let m_root = self.to_root(&frame)?;
            let m_fixed = mat4_mul(&inv_fixed, &m_root);
            out.insert(frame, m_fixed);
        }
        Ok((fixed_frame, out, warnings))
    }
}

fn roots_first(roots: &[String], _fixed: &str) -> String {
    roots.first().cloned().unwrap_or_default()
}

const MAT4_ID: [f64; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// 边 (parent, child) → 列主序 mat4（把 child 系点映射到 parent 系）。
fn edge_mat4(e: &TfEdge) -> [f64; 16] {
    let [x, y, z, w] = e.rotation;
    let xx = x * x;
    let yy = y * y;
    let zz = z * z;
    let xy = x * y;
    let xz = x * z;
    let yz = y * z;
    let wx = w * x;
    let wy = w * y;
    let wz = w * z;
    // 行主序旋转元素 r[row][col]
    let r = [
        [1.0 - 2.0 * (yy + zz), 2.0 * (xy - wz), 2.0 * (xz + wy)],
        [2.0 * (xy + wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz - wx)],
        [2.0 * (xz - wy), 2.0 * (yz + wx), 1.0 - 2.0 * (xx + yy)],
    ];
    let mut m = [0.0f64; 16];
    for c in 0..3 {
        for row in 0..3 {
            m[c * 4 + row] = r[row][c];
        }
        m[12 + c] = e.translation[c];
    }
    m[15] = 1.0;
    m
}

/// 列主序 4x4 乘法 a*b（先施加 b 再 a）。
fn mat4_mul(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut o = [0.0f64; 16];
    for c in 0..4 {
        for r in 0..4 {
            let mut s = 0.0;
            for k in 0..4 {
                s += a[k * 4 + r] * b[c * 4 + k];
            }
            o[c * 4 + r] = s;
        }
    }
    o
}

/// 刚体变换求逆：[R|t]^-1 = [R^T | -R^T t]。
pub fn rigid_inverse(m: &[f64; 16]) -> [f64; 16] {
    let mut o = [0.0f64; 16];
    for c in 0..3 {
        for r in 0..3 {
            o[r * 4 + c] = m[c * 4 + r];
        }
    }
    for c in 0..3 {
        let mut s = 0.0;
        for k in 0..3 {
            s += m[c * 4 + k] * m[12 + k];
        }
        o[12 + c] = -s;
    }
    o[15] = 1.0;
    o
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn edge(parent: &str, child: &str, tx: f64, ty: f64, deg: f64) -> TfEdge {
        // 绕 Z 的 deg 角 + 平移，构造合法边
        let rad = deg.to_radians();
        TfEdge {
            parent: parent.into(),
            child: child.into(),
            translation: [tx, ty, 0.0],
            rotation: [0.0, 0.0, (rad / 2.0).sin(), (rad / 2.0).cos()],
            log_time_ns: 100,
        }
    }

    #[test]
    fn corpus_flat_shape() {
        let v = json!({
            "child_frame_id": "Body", "parent_frame_id": "DR",
            "rotation": {"w": 0.998, "x": 0.0, "y": 0.0, "z": 0.0555},
            "timestamp": {"nsec": 0, "sec": 0},
            "translation": {"x": -158.02, "y": 123.117, "z": 0.0}
        });
        let mut out = Vec::new();
        parse_frame_transforms(&v, 42, &mut out);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].parent, "DR");
        assert_eq!(out[0].child, "Body");
        assert_eq!(out[0].translation, [-158.02, 123.117, 0.0]);
        assert_eq!(out[0].log_time_ns, 42);
    }

    #[test]
    fn foxglove_wrapper_and_ros_shapes() {
        let fg = json!({"frameTransforms": [
            {"parent": {"frame_id": "map"}, "child": {"frame_id": "odom"},
             "translation": {"x": 1, "y": 2, "z": 3}, "rotation": {"x": 0, "y": 0, "z": 0, "w": 1}}
        ]});
        let mut out = Vec::new();
        parse_frame_transforms(&fg, 1, &mut out);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].parent, "map");

        let ros = json!({"transforms": [
            {"header": {"frame_id": "odom"}, "child_frame_id": "base_link",
             "transform": {"translation": {"x": 4, "y": 0, "z": 0},
                           "rotation": {"x": 0, "y": 0, "z": 0, "w": 1}}}
        ]});
        let mut out2 = Vec::new();
        parse_frame_transforms(&ros, 2, &mut out2);
        assert_eq!(out2.len(), 1);
        assert_eq!(out2[0].parent, "odom");
        assert_eq!(out2[0].translation, [4.0, 0.0, 0.0]);
    }

    #[test]
    fn chain_evaluation_to_root() {
        // DR → B（平移 (1,0,0)，无旋转）→ C（平移 (0,2,0)，无旋转）
        let mut t = TfTree::new();
        t.insert(edge("DR", "B", 1.0, 0.0, 0.0));
        t.insert(edge("B", "C", 0.0, 2.0, 0.0));
        let (fixed, frames, _) = t.evaluate("").unwrap();
        assert_eq!(fixed, "DR");
        // C 在 DR 系中 (1,2,0)
        let mc = frames["C"];
        assert_eq!(mc[12], 1.0);
        assert_eq!(mc[13], 2.0);
        // B 在 DR 系 (1,0,0)
        assert_eq!(frames["B"][12], 1.0);
        assert_eq!(frames["DR"][12], 0.0);
    }

    #[test]
    fn rotation_composition() {
        // DR → B：绕 Z 90° + 平移 (10,0,0)。B 系中点 (1,0,0) → DR 系 (10,1,0)。
        let mut t = TfTree::new();
        t.insert(edge("DR", "B", 10.0, 0.0, 90.0));
        let (_, frames, _) = t.evaluate("").unwrap();
        let m = &frames["B"];
        // m * (1,0,0,1)
        let px = m[0] * 1.0 + m[4] * 0.0 + m[8] * 0.0 + m[12];
        let py = m[1] * 1.0 + m[5] * 0.0 + m[9] * 0.0 + m[13];
        let pz = m[2] * 1.0 + m[6] * 0.0 + m[10] * 0.0 + m[14];
        assert!((px - 10.0).abs() < 1e-9, "px={px}");
        assert!((py - 1.0).abs() < 1e-9, "py={py}");
        assert!((pz - 0.0).abs() < 1e-9, "pz={pz}");
    }

    #[test]
    fn fixed_frame_middle_of_chain() {
        // DR → B → C，fixed = B：C 相对 B 应为平移 (0,2,0)；DR 相对 B 为 (-1,0,0)
        let mut t = TfTree::new();
        t.insert(edge("DR", "B", 1.0, 0.0, 0.0));
        t.insert(edge("B", "C", 0.0, 2.0, 0.0));
        let (fixed, frames, _) = t.evaluate("B").unwrap();
        assert_eq!(fixed, "B");
        assert_eq!(frames["C"][12], 0.0);
        assert_eq!(frames["C"][13], 2.0);
        assert!((frames["DR"][12] + 1.0).abs() < 1e-9);
        // 身份：B 相对 B 为单位阵
        assert_eq!(frames["B"], MAT4_ID);
    }

    #[test]
    fn latest_wins_per_child() {
        let mut t = TfTree::new();
        let mut old = edge("DR", "B", 1.0, 0.0, 0.0);
        old.log_time_ns = 10;
        let mut new = edge("DR", "B", 5.0, 0.0, 0.0);
        new.log_time_ns = 20;
        t.insert(old);
        t.insert(new);
        let (_, frames, _) = t.evaluate("").unwrap();
        assert_eq!(frames["B"][12], 5.0);
        // 乱序到达：旧时间戳不覆盖新值
        let mut stale = edge("DR", "B", 99.0, 0.0, 0.0);
        stale.log_time_ns = 5;
        t.insert(stale);
        let (_, frames2, _) = t.evaluate("").unwrap();
        assert_eq!(frames2["B"][12], 5.0);
    }

    #[test]
    fn cycle_and_broken_chain_detection() {
        let mut t = TfTree::new();
        t.insert(edge("A", "B", 0.0, 0.0, 0.0));
        t.insert(edge("B", "A", 0.0, 0.0, 0.0)); // 环
        assert!(t.evaluate("").is_err());

        let mut t2 = TfTree::new();
        t2.insert(edge("X", "Y", 1.0, 0.0, 0.0));
        assert!(t2.evaluate("NOPE").is_err()); // fixed 不在树中
    }

    #[test]
    fn rigid_inverse_roundtrip() {
        let e = edge("P", "C", 3.0, -4.0, 37.0);
        let m = edge_mat4(&e);
        let inv = rigid_inverse(&m);
        let id = mat4_mul(&m, &inv);
        for (i, v) in id.iter().enumerate() {
            let target = if i % 5 == 0 { 1.0 } else { 0.0 };
            assert!((v - target).abs() < 1e-9, "idx {i}: {v}");
        }
    }
}
