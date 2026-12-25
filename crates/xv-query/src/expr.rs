//! 表达式引擎：过滤表达式（比较/逻辑/算术/括号）+ JSON 路径求值。
//!
//! 语法：
//! ```text
//! or_expr   := and_expr ( "||" | "or"  and_expr )*
//! and_expr  := cmp_expr ( "&&" | "and" cmp_expr )*
//! cmp_expr  := term ( ( ">" | "<" | ">=" | "<=" | "==" | "!=" ) term )?
//! term      := factor ( ( "+" | "-" ) factor )*
//! factor    := unary ( ( "*" | "/" ) unary )*
//! unary     := [ "-" | "!" ] primary
//! primary   := number | path | "(" or_expr ")" | true | false
//! path      := ident ( "." ( ident | number ) )*
//! ```
//! 特殊变量 `size`：消息字节长度（转换器注入绑定）。
//! 求值语义：缺失路径或类型不匹配 -> 求值结果为"缺失"，
//! 过滤语义下视为 false（不通过）。

use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Num(f64),
    Bool(bool),
    Path(Vec<String>),
    Size,
    Not(Box<Expr>),
    Neg(Box<Expr>),
    Bin {
        op: BinOp,
        left: Box<Expr>,
        right: Box<Expr>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Gt,
    Lt,
    Ge,
    Le,
    Eq,
    Ne,
    And,
    Or,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError {
    pub message: String,
    pub pos: usize,
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "表达式解析失败 @{}：{}", self.pos, self.message)
    }
}

impl std::error::Error for ParseError {}

// ---------------------------------------------------------------- 词法

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f64),
    Ident(String),
    Gt,
    Lt,
    Ge,
    Le,
    Eq,
    Ne,
    And,
    Or,
    Not,
    Plus,
    Minus,
    Star,
    Slash,
    LParen,
    RParen,
    Dot,
}

fn tokenize(src: &str) -> Result<Vec<(Tok, usize)>, ParseError> {
    let mut out = Vec::new();
    let b = src.as_bytes();
    let mut i = 0usize;
    while i < b.len() {
        let start = i;
        match b[i] {
            b' ' | b'\t' | b'\n' | b'\r' => i += 1,
            b'(' => {
                out.push((Tok::LParen, i));
                i += 1;
            }
            b')' => {
                out.push((Tok::RParen, i));
                i += 1;
            }
            b'.' => {
                out.push((Tok::Dot, i));
                i += 1;
            }
            b'+' => {
                out.push((Tok::Plus, i));
                i += 1;
            }
            b'-' => {
                out.push((Tok::Minus, i));
                i += 1;
            }
            b'*' => {
                out.push((Tok::Star, i));
                i += 1;
            }
            b'/' => {
                out.push((Tok::Slash, i));
                i += 1;
            }
            b'>' => {
                if b.get(i + 1) == Some(&b'=') {
                    out.push((Tok::Ge, i));
                    i += 2;
                } else {
                    out.push((Tok::Gt, i));
                    i += 1;
                }
            }
            b'<' => {
                if b.get(i + 1) == Some(&b'=') {
                    out.push((Tok::Le, i));
                    i += 2;
                } else {
                    out.push((Tok::Lt, i));
                    i += 1;
                }
            }
            b'=' => {
                if b.get(i + 1) == Some(&b'=') {
                    out.push((Tok::Eq, i));
                    i += 2;
                } else {
                    return Err(ParseError {
                        message: "单个 '=' 不合法（比较用 '=='）".into(),
                        pos: i,
                    });
                }
            }
            b'!' => {
                if b.get(i + 1) == Some(&b'=') {
                    out.push((Tok::Ne, i));
                    i += 2;
                } else {
                    out.push((Tok::Not, i));
                    i += 1;
                }
            }
            b'&' => {
                if b.get(i + 1) == Some(&b'&') {
                    out.push((Tok::And, i));
                    i += 2;
                } else {
                    return Err(ParseError {
                        message: "单个 '&' 不合法（逻辑与用 '&&'）".into(),
                        pos: i,
                    });
                }
            }
            b'|' => {
                if b.get(i + 1) == Some(&b'|') {
                    out.push((Tok::Or, i));
                    i += 2;
                } else {
                    return Err(ParseError {
                        message: "单个 '|' 不合法（逻辑或用 '||'）".into(),
                        pos: i,
                    });
                }
            }
            b'0'..=b'9' => {
                let mut end = i;
                while end < b.len() && b[end].is_ascii_digit() {
                    end += 1;
                }
                // 路径里的数字是数组下标（`entities.0.lines`）：紧跟在 '.' 后面的数字不吃小数点。
                // 否则 `0.lines` 会被切成 `0.` 和 `lines` 两个记号，下标后面就接不上字段了。
                // 小数点只在后面还有数字时才算数字的一部分（`1.` 不再当 1.0）
                let in_path = matches!(out.last(), Some((Tok::Dot, _)));
                if !in_path
                    && b.get(end) == Some(&b'.')
                    && b.get(end + 1).is_some_and(u8::is_ascii_digit)
                {
                    end += 1;
                    while end < b.len() && b[end].is_ascii_digit() {
                        end += 1;
                    }
                }
                let text = &src[start..end];
                let v: f64 = text.parse().map_err(|_| ParseError {
                    message: format!("数字无效：{text}"),
                    pos: start,
                })?;
                out.push((Tok::Num(v), start));
                i = end;
            }
            c if c.is_ascii_alphabetic() || c == b'_' => {
                let mut end = i;
                while end < b.len() && (b[end].is_ascii_alphanumeric() || b[end] == b'_') {
                    end += 1;
                }
                let word = &src[start..end];
                let tok = match word {
                    "and" => Tok::And,
                    "or" => Tok::Or,
                    "not" => Tok::Not,
                    "true" => Tok::Num(1.0),
                    "false" => Tok::Num(0.0),
                    _ => Tok::Ident(word.to_string()),
                };
                out.push((tok, start));
                i = end;
            }
            other => {
                return Err(ParseError {
                    message: format!("非法字符 '{}'", other as char),
                    pos: i,
                });
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- 语法分析

struct Parser {
    toks: Vec<(Tok, usize)>,
    pos: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.pos).map(|(t, _)| t)
    }

    fn next(&mut self) -> Option<(Tok, usize)> {
        let t = self.toks.get(self.pos).cloned();
        if t.is_some() {
            self.pos += 1;
        }
        t
    }

    fn expect(&mut self, tok: &Tok) -> Result<(), ParseError> {
        match self.next() {
            Some((t, _pos)) if &t == tok => Ok(()),
            Some((t, pos)) => Err(ParseError {
                message: format!("期望 {tok:?}，得到 {t:?}"),
                pos,
            }),
            None => Err(ParseError {
                message: format!("期望 {tok:?}，输入结束"),
                pos: usize::MAX,
            }),
        }
    }

    fn parse_or(&mut self) -> Result<Expr, ParseError> {
        let mut left = self.parse_and()?;
        while matches!(self.peek(), Some(Tok::Or)) {
            self.next();
            let right = self.parse_and()?;
            left = Expr::Bin {
                op: BinOp::Or,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> Result<Expr, ParseError> {
        let mut left = self.parse_cmp()?;
        while matches!(self.peek(), Some(Tok::And)) {
            self.next();
            let right = self.parse_cmp()?;
            left = Expr::Bin {
                op: BinOp::And,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_cmp(&mut self) -> Result<Expr, ParseError> {
        let left = self.parse_add()?;
        let op = match self.peek() {
            Some(Tok::Gt) => Some(BinOp::Gt),
            Some(Tok::Lt) => Some(BinOp::Lt),
            Some(Tok::Ge) => Some(BinOp::Ge),
            Some(Tok::Le) => Some(BinOp::Le),
            Some(Tok::Eq) => Some(BinOp::Eq),
            Some(Tok::Ne) => Some(BinOp::Ne),
            _ => None,
        };
        if let Some(op) = op {
            self.next();
            let right = self.parse_add()?;
            return Ok(Expr::Bin {
                op,
                left: Box::new(left),
                right: Box::new(right),
            });
        }
        Ok(left)
    }

    fn parse_add(&mut self) -> Result<Expr, ParseError> {
        let mut left = self.parse_mul()?;
        loop {
            let op = match self.peek() {
                Some(Tok::Plus) => BinOp::Add,
                Some(Tok::Minus) => BinOp::Sub,
                _ => break,
            };
            self.next();
            let right = self.parse_mul()?;
            left = Expr::Bin {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_mul(&mut self) -> Result<Expr, ParseError> {
        let mut left = self.parse_unary()?;
        loop {
            let op = match self.peek() {
                Some(Tok::Star) => BinOp::Mul,
                Some(Tok::Slash) => BinOp::Div,
                _ => break,
            };
            self.next();
            let right = self.parse_unary()?;
            left = Expr::Bin {
                op,
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Ok(left)
    }

    fn parse_unary(&mut self) -> Result<Expr, ParseError> {
        match self.peek() {
            Some(Tok::Minus) => {
                self.next();
                Ok(Expr::Neg(Box::new(self.parse_unary()?)))
            }
            Some(Tok::Not) => {
                self.next();
                Ok(Expr::Not(Box::new(self.parse_unary()?)))
            }
            _ => self.parse_primary(),
        }
    }

    fn parse_primary(&mut self) -> Result<Expr, ParseError> {
        let (tok, pos) = self.next().ok_or_else(|| ParseError {
            message: "表达式意外结束".into(),
            pos: usize::MAX,
        })?;
        match tok {
            Tok::Num(v) => Ok(Expr::Num(v)),
            Tok::LParen => {
                let e = self.parse_or()?;
                self.expect(&Tok::RParen)?;
                Ok(e)
            }
            Tok::Ident(name) => {
                if name == "size" {
                    return Ok(Expr::Size);
                }
                let mut path = vec![name];
                while matches!(self.peek(), Some(Tok::Dot)) {
                    self.next();
                    match self.next() {
                        Some((Tok::Ident(seg), _)) => path.push(seg),
                        Some((Tok::Num(v), _)) => path.push(format!("{}", v as u64)),
                        Some((other_tok, pos)) => {
                            return Err(ParseError {
                                message: format!("路径 '.' 后应为标识符或数字，得到 {other_tok:?}"),
                                pos,
                            })
                        }
                        None => {
                            return Err(ParseError {
                                message: "路径 '.' 后输入结束".into(),
                                pos: usize::MAX,
                            })
                        }
                    }
                }
                Ok(Expr::Path(path))
            }
            other => Err(ParseError {
                message: format!("意外的记号 {other:?}"),
                pos,
            }),
        }
    }
}

/// 解析过滤/查询表达式。
pub fn parse(src: &str) -> Result<Expr, ParseError> {
    let toks = tokenize(src)?;
    if toks.is_empty() {
        return Err(ParseError {
            message: "空表达式".into(),
            pos: 0,
        });
    }
    let mut p = Parser { toks, pos: 0 };
    let e = p.parse_or()?;
    if p.pos != p.toks.len() {
        return Err(ParseError {
            message: format!("存在未消费的记号（位置 {}）", p.toks[p.pos].1),
            pos: p.toks[p.pos].1,
        });
    }
    Ok(e)
}

// ---------------------------------------------------------------- 求值

/// 求值结果：数值 / 布尔 / 缺失（路径不存在、类型不符、除零）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Val {
    Num(f64),
    Bool(bool),
    Missing,
}

impl Val {
    /// 过滤语义：缺失 -> false。
    pub fn truthy(&self) -> bool {
        match self {
            Self::Num(v) => *v != 0.0,
            Self::Bool(b) => *b,
            Self::Missing => false,
        }
    }
}

/// 求值：`msg` 为消息 JSON（json 编码通道），`size` 为消息字节长度。
pub fn eval(expr: &Expr, msg: Option<&Value>, size: usize) -> Val {
    match expr {
        Expr::Num(v) => Val::Num(*v),
        Expr::Bool(b) => Val::Bool(*b),
        Expr::Size => Val::Num(size as f64),
        Expr::Path(path) => {
            let Some(msg) = msg else {
                return Val::Missing;
            };
            json_lookup(msg, path).map_or(Val::Missing, |v| match v {
                Value::Number(n) => n.as_f64().map(Val::Num).unwrap_or(Val::Missing),
                Value::Bool(b) => Val::Bool(*b),
                Value::String(s) => s.parse::<f64>().map(Val::Num).unwrap_or(Val::Missing),
                _ => Val::Missing,
            })
        }
        Expr::Neg(inner) => match eval(inner, msg, size) {
            Val::Num(v) => Val::Num(-v),
            _ => Val::Missing,
        },
        Expr::Not(inner) => Val::Bool(!eval(inner, msg, size).truthy()),
        Expr::Bin { op, left, right } => {
            // 短路
            match op {
                BinOp::And => {
                    if !eval(left, msg, size).truthy() {
                        return Val::Bool(false);
                    }
                    return Val::Bool(eval(right, msg, size).truthy());
                }
                BinOp::Or => {
                    if eval(left, msg, size).truthy() {
                        return Val::Bool(true);
                    }
                    return Val::Bool(eval(right, msg, size).truthy());
                }
                _ => {}
            }
            let l = eval(left, msg, size);
            let r = eval(right, msg, size);
            match (l, r) {
                (Val::Num(a), Val::Num(b)) => match op {
                    BinOp::Add => Val::Num(a + b),
                    BinOp::Sub => Val::Num(a - b),
                    BinOp::Mul => Val::Num(a * b),
                    BinOp::Div => {
                        if b == 0.0 {
                            Val::Missing
                        } else {
                            Val::Num(a / b)
                        }
                    }
                    BinOp::Gt => Val::Bool(a > b),
                    BinOp::Lt => Val::Bool(a < b),
                    BinOp::Ge => Val::Bool(a >= b),
                    BinOp::Le => Val::Bool(a <= b),
                    BinOp::Eq => Val::Bool(a == b),
                    BinOp::Ne => Val::Bool(a != b),
                    BinOp::And | BinOp::Or => Val::Missing,
                },
                (Val::Bool(a), Val::Bool(b)) => match op {
                    BinOp::Eq => Val::Bool(a == b),
                    BinOp::Ne => Val::Bool(a != b),
                    _ => Val::Missing,
                },
                _ => Val::Missing,
            }
        }
    }
}

fn json_lookup<'a>(v: &'a Value, path: &[String]) -> Option<&'a Value> {
    let mut cur = v;
    for seg in path {
        cur = match cur {
            Value::Object(map) => map.get(seg)?,
            Value::Array(arr) => {
                let i: usize = seg.parse().ok()?;
                arr.get(i)?
            }
            _ => return None,
        };
    }
    Some(cur)
}

/// 便捷：解析 + 过滤一条消息。
pub fn filter_message(src: &str, msg: Option<&Value>, size: usize) -> Result<bool, ParseError> {
    Ok(eval(&parse(src)?, msg, size).truthy())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn eval_ok(src: &str, msg: Option<&Value>, size: usize) -> bool {
        filter_message(src, msg, size).unwrap()
    }

    #[test]
    fn comparisons() {
        let msg = json!({"speed": 3.5, "gear": {"value": 2}, "points": [1.0, 5.0, 9.0]});
        assert!(eval_ok("speed > 3", Some(&msg), 100));
        assert!(!eval_ok("speed > 4", Some(&msg), 100));
        assert!(eval_ok("gear.value == 2", Some(&msg), 100));
        assert!(eval_ok("points.2 > points.0", Some(&msg), 100));
        assert!(!eval_ok("points.0 >= points.2", Some(&msg), 100));
    }

    #[test]
    fn logic_and_arithmetic() {
        let msg = json!({"a": 1.0, "b": 2.0});
        assert!(eval_ok("a == 1 && b == 2", Some(&msg), 10));
        assert!(eval_ok("a == 9 || b == 2", Some(&msg), 10));
        assert!(eval_ok("!(a == 9)", Some(&msg), 10));
        assert!(eval_ok("a + b == 3", Some(&msg), 10));
        assert!(eval_ok("b / a == 2", Some(&msg), 10));
        assert!(eval_ok("-a < 0", Some(&msg), 10));
    }

    #[test]
    fn size_binding_and_missing_paths() {
        assert!(eval_ok("size == 512", None, 512));
        assert!(eval_ok("size > 0", None, 1));
        // 缺失路径 -> false
        assert!(!eval_ok("missing.x > 0", Some(&json!({})), 10));
        // 除零 -> 缺失 -> false
        assert!(!eval_ok("1 / 0 > 0", None, 10));
    }

    #[test]
    fn array_index_then_field() {
        let msg = json!({
            "entities": [{"lines": [{"thickness": 0.12}, {"thickness": 0.5}]}, {"lines": [{"thickness": 0.5}]}],
            "grid": [[1.5, 2.5], [3.5, 4.5]],
            "v": 1.25,
        });
        // 数字记号曾把下标后面的小数点吞掉（`0.lines` → `0.` + `lines`），下标后面接不了字段
        assert!(eval_ok(
            "entities.0.lines.0.thickness == 0.12",
            Some(&msg),
            10
        ));
        assert!(eval_ok(
            "entities.0.lines.1.thickness > 0.3",
            Some(&msg),
            10
        ));
        assert!(eval_ok(
            "entities.1.lines.0.thickness == entities.0.lines.1.thickness",
            Some(&msg),
            10
        ));
        assert!(eval_ok("grid.0.1 == 2.5", Some(&msg), 10));
        assert!(eval_ok("grid.1.0 > grid.0.1", Some(&msg), 10));
        // 字面量的小数不受影响；小数点后面不是数字时不并进数字里
        assert!(eval_ok("v == 1.25", Some(&msg), 10));
        assert!(eval_ok(
            "entities.0.lines.0.thickness < 0.2",
            Some(&msg),
            10
        ));
        assert!(parse("x == 1.2.3").is_err());
    }

    #[test]
    fn parse_errors() {
        assert!(parse("").is_err());
        assert!(parse("a =").is_err()); // 单等号
        assert!(parse("a & b").is_err()); // 单 &
        assert!(parse("(a == 1").is_err()); // 括号未闭
        assert!(parse("a == 1 b").is_err()); // 残余记号
    }

    #[test]
    fn fuzz_never_panics() {
        // 确定性伪随机字节：任意输入解析/求值不 panic
        let mut seed = 0x1234_5678u64;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        const CHARS: &[u8] = b"abc0123().<>=!&|/*-+ _";
        for _ in 0..2000 {
            let len = (next() % 24) as usize;
            let src: String = (0..len)
                .map(|_| CHARS[(next() as usize) % CHARS.len()] as char)
                .collect();
            if let Ok(expr) = parse(&src) {
                let _ = eval(&expr, Some(&json!({"a": 1.0, "b": [1.0, 2.0]})), 42);
            }
        }
    }
}
