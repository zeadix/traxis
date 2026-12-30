//! Bounded ROS 2 IDL subset for strict, native field projection.
use std::collections::{HashMap, HashSet};

use crate::Prim;

const MAX_DEPTH: usize = 32;
const MAX_TOKENS: usize = 262_144;
const MAX_MEMBER_ID: u32 = 0x0fff_bfff;
const SECTION: &str =
    "================================================================================";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Extensibility {
    Final,
    Appendable,
    Mutable,
}

pub(crate) enum Type {
    Scalar(Prim),
    String(Option<usize>),
    Structure(String),
    Sequence(Box<Type>, Option<usize>),
    Array(Box<Type>, Vec<usize>),
}

pub(crate) struct Member {
    pub name: String,
    pub id: u32,
    pub ty: Type,
    pub optional: bool,
}

pub(crate) struct Structure {
    pub layout: Option<Extensibility>,
    pub fields: Vec<Member>,
    pub by_id: HashMap<u32, usize>,
}

/// An offline schema for strict XCDR projection. No external includes are opened.
pub struct IdlDecoder {
    pub(crate) root: String,
    pub(crate) definitions: HashMap<String, Structure>,
    pub(crate) aliases: HashMap<String, Type>,
}

impl IdlDecoder {
    pub fn new(type_name: &str, bytes: &[u8]) -> Result<Self, String> {
        let source = std::str::from_utf8(bytes).map_err(|_| "ROS IDL 必须为 UTF-8")?;
        let source = without_comments(source)?;
        let name = type_name.replace("::", "/");
        if !name.split('/').all(identifier) {
            return Err("ROS IDL 根类型名称无效".into());
        }
        let mut parser = Parser::default();
        if source.trim_start().starts_with(SECTION) {
            let sections = sections(&source)?;
            let mut seen = HashSet::new();
            let mut active = HashSet::new();
            parse_section(&name, &sections, &mut seen, &mut active, &mut parser, 0)?;
        } else {
            let (clean, imports) = preprocess(&source)?;
            if !imports.is_empty() {
                return Err("ROS IDL 缺少内嵌依赖定义".into());
            }
            parser.file(&clean)?;
        }
        let root = name.replace('/', "::");
        if !parser.definitions.contains_key(&root) {
            return Err("ROS IDL 缺少与 schema 名称一致的根定义".into());
        }
        let names: HashSet<_> = parser
            .definitions
            .keys()
            .chain(parser.aliases.keys())
            .cloned()
            .collect();
        for (name, alias) in &mut parser.aliases {
            let (module, _) = name.rsplit_once("::").unwrap_or(("", name));
            resolve_type(alias, module, &names)?;
        }
        for (name, structure) in &mut parser.definitions {
            let (module, _) = name.rsplit_once("::").unwrap_or(("", name));
            for member in &mut structure.fields {
                resolve_type(&mut member.ty, module, &names)?;
            }
        }
        Ok(Self {
            root,
            definitions: parser.definitions,
            aliases: parser.aliases,
        })
    }
}

fn identifier(token: &str) -> bool {
    let mut bytes = token.bytes();
    bytes
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == b'_')
        && bytes.all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

fn sections(source: &str) -> Result<HashMap<&str, String>, &'static str> {
    let mut parts = HashMap::new();
    let mut lines = source.lines();
    let mut current = None;
    while let Some(line) = lines.next() {
        if line == SECTION {
            let name = lines
                .next()
                .and_then(|s| s.strip_prefix("IDL: "))
                .filter(|s| s.split('/').all(identifier))
                .ok_or("ROS IDL 分段名称无效")?;
            if parts.insert(name, String::new()).is_some() {
                return Err("ROS IDL 分段重复");
            }
            current = Some(name);
        } else if let Some(name) = current {
            let part = parts.get_mut(name).ok_or("ROS IDL 分段无效")?;
            part.push_str(line);
            part.push('\n');
        } else if !line.trim().is_empty() {
            return Err("ROS IDL 分段缺少头部");
        }
    }
    Ok(parts)
}

fn parse_section<'a>(
    name: &'a str,
    files: &'a HashMap<&str, String>,
    seen: &mut HashSet<&'a str>,
    active: &mut HashSet<&'a str>,
    parser: &mut Parser,
    depth: usize,
) -> Result<(), &'static str> {
    if depth >= MAX_DEPTH || active.contains(name) {
        return Err("ROS IDL 包含链循环或超出深度预算");
    }
    if seen.contains(name) {
        return Ok(());
    }
    let source = files.get(name).ok_or("ROS IDL 缺少内嵌依赖定义")?;
    active.insert(name);
    let (clean, imports) = preprocess(source)?;
    for include in imports {
        parse_section(include, files, seen, active, parser, depth + 1)?;
    }
    parser.file(&clean)?;
    active.remove(name);
    seen.insert(name);
    Ok(())
}

fn without_comments(source: &str) -> Result<String, &'static str> {
    let source = source.trim_start_matches('﻿');
    let bytes = source.as_bytes();
    let mut clean = String::with_capacity(source.len());
    let mut start = 0;
    let mut index = 0;
    while index < bytes.len() {
        if matches!(bytes[index], b'"' | b'\'') {
            index += quoted_width(&bytes[index..])?;
        } else if matches!(bytes[index..], [b'/', b'/' | b'*', ..]) {
            clean.push_str(&source[start..index]);
            if bytes[index + 1] == b'/' {
                index = source[index..]
                    .find('\n')
                    .map_or(bytes.len(), |offset| index + offset);
            } else {
                let size = source[index + 2..]
                    .find("*/")
                    .ok_or("ROS IDL 块注释未闭合")?;
                let end = index + 4 + size;
                for character in source[index..end].chars() {
                    if character == '\n' {
                        clean.push('\n');
                    }
                }
                index = end;
            }
            clean.push(' ');
            start = index;
        } else {
            index += 1;
        }
    }
    clean.push_str(&source[start..]);
    Ok(clean)
}

fn quoted_width(bytes: &[u8]) -> Result<usize, &'static str> {
    let mut escaped = false;
    bytes[1..]
        .iter()
        .position(|b| {
            let end = !escaped && *b == bytes[0];
            escaped = !escaped && *b == b'\\';
            end
        })
        .map(|i| i + 2)
        .ok_or("ROS IDL 字符串未闭合")
}

/// MCAP ros2idl only interprets bundled file includes. Other directives
/// carry no semantics in this representation.
fn preprocess(source: &str) -> Result<(String, Vec<&str>), &'static str> {
    let mut clean = String::with_capacity(source.len());
    let mut imports = Vec::new();
    for line in source.lines() {
        if let Some(directive) = line.trim_start().strip_prefix('#') {
            let directive = directive.trim_start();
            if let Some(argument) = directive.strip_prefix("include").filter(|tail| {
                tail.starts_with(|c: char| c.is_whitespace() || c == '"' || c == '<')
            }) {
                let argument = argument.split("//").next().unwrap_or("").trim();
                let name = argument
                    .strip_prefix('"')
                    .and_then(|argument| argument.strip_suffix('"'))
                    .or_else(|| {
                        argument
                            .strip_prefix('<')
                            .and_then(|argument| argument.strip_suffix('>'))
                    })
                    .and_then(|argument| argument.strip_suffix(".idl"))
                    .filter(|argument| argument.split('/').all(identifier))
                    .ok_or("ROS IDL include 需要内嵌的包资源名称")?;
                imports.push(name);
            }
        } else {
            clean.push_str(line);
            clean.push('\n');
        }
    }
    Ok((clean, imports))
}

fn resolve_type(ty: &mut Type, module: &str, definitions: &HashSet<String>) -> Result<(), String> {
    match ty {
        Type::Structure(path) => {
            if let Some(absolute) = path.strip_prefix("::") {
                if definitions.contains(absolute) {
                    *path = absolute.to_owned();
                    return Ok(());
                }
            } else {
                let mut scope = module;
                loop {
                    let candidate = if scope.is_empty() {
                        path.to_owned()
                    } else {
                        format!("{scope}::{path}")
                    };
                    if definitions.contains(&candidate) {
                        *path = candidate;
                        return Ok(());
                    }
                    if scope.is_empty() {
                        break;
                    }
                    scope = scope.rsplit_once("::").map_or("", |(prefix, _)| prefix);
                }
            }
            Err(format!("ROS IDL 类型缺少定义：{path}"))
        }
        Type::Sequence(item, _) | Type::Array(item, _) => resolve_type(item, module, definitions),
        _ => Ok(()),
    }
}

#[derive(Default)]
struct Parser {
    definitions: HashMap<String, Structure>,
    aliases: HashMap<String, Type>,
    token_count: usize,
}

impl Parser {
    fn file(&mut self, source: &str) -> Result<(), &'static str> {
        let mut tokens = Tokens::lex(source, &mut self.token_count)?;
        self.scope(&mut tokens, "", 0)?;
        if tokens.peek().is_some() {
            return Err("ROS IDL 定义存在未匹配的作用域");
        }
        Ok(())
    }

    fn scope(
        &mut self,
        tokens: &mut Tokens<'_>,
        prefix: &str,
        depth: usize,
    ) -> Result<(), &'static str> {
        if depth >= MAX_DEPTH {
            return Err("ROS IDL 模块嵌套太深");
        }
        while tokens.peek().is_some_and(|token| token != "}") {
            let annotations = tokens.annotations()?;
            let declaration = tokens.next()?;
            match declaration {
                "module" => {
                    if annotations.layout.is_some()
                        || annotations.id.is_some()
                        || annotations.optional
                    {
                        return Err("ROS IDL 模块标注不受支持");
                    }
                    let module = tokens.name()?;
                    tokens.expect("{")?;
                    self.scope(tokens, &qualified(prefix, module), depth + 1)?;
                    tokens.expect("}")?;
                }
                "struct" => {
                    if annotations.id.is_some() || annotations.optional {
                        return Err("ROS IDL 结构体标注不受支持");
                    }
                    let name = qualified(prefix, tokens.name()?);
                    let layout = annotations.layout;
                    tokens.expect("{")?;
                    let mut fields = Vec::new();
                    let mut names = HashSet::new();
                    let mut by_id = HashMap::new();
                    let mut next_id = 0_u32;
                    while !tokens.eat("}") {
                        let annotations = tokens.annotations()?;
                        if annotations.layout.is_some() {
                            return Err("ROS IDL 成员的可扩展性标注无效");
                        }
                        let ty = tokens.ty(0)?;
                        let field = tokens.name()?;
                        let ty = tokens.dimensions(ty)?;
                        let id = annotations.id.unwrap_or(next_id);
                        if id > MAX_MEMBER_ID
                            || by_id.insert(id, fields.len()).is_some()
                            || !names.insert(field)
                        {
                            return Err("ROS IDL 成员名称或 ID 无效、重复");
                        }
                        next_id = id + 1;
                        fields.push(Member {
                            name: field.to_owned(),
                            id,
                            ty,
                            optional: annotations.optional,
                        });
                        tokens.expect(";")?;
                    }
                    if fields.is_empty()
                        || self.aliases.contains_key(&name)
                        || self
                            .definitions
                            .insert(
                                name,
                                Structure {
                                    layout,
                                    fields,
                                    by_id,
                                },
                            )
                            .is_some()
                    {
                        return Err("ROS IDL 结构体为空或重复");
                    }
                }
                "typedef" => {
                    if annotations.layout.is_some()
                        || annotations.id.is_some()
                        || annotations.optional
                    {
                        return Err("ROS IDL 类型别名标注不受支持");
                    }
                    let ty = tokens.ty(0)?;
                    let name = qualified(prefix, tokens.name()?);
                    let ty = tokens.dimensions(ty)?;
                    if self.definitions.contains_key(&name)
                        || self.aliases.insert(name, ty).is_some()
                    {
                        return Err("ROS IDL 类型名称重复");
                    }
                }
                "const" => {
                    // Constants do not appear on the wire; bounds and IDs still
                    // require literals so no constant substitution is implied.
                    tokens.ty(0)?;
                    tokens.name()?;
                    tokens.expect("=")?;
                    while tokens.peek().is_some_and(|token| token != ";") {
                        match tokens.next()? {
                            "{" | "}" | "=" => return Err("ROS IDL 常量无效"),
                            _ => {}
                        }
                    }
                }
                _ => return Err("ROS IDL 声明不在支持的结构体子集中"),
            }
            tokens.expect(";")?;
        }
        Ok(())
    }
}

fn qualified(prefix: &str, name: &str) -> String {
    if prefix.is_empty() {
        name.to_owned()
    } else {
        format!("{prefix}::{name}")
    }
}

#[derive(Default)]
struct Annotations {
    layout: Option<Extensibility>,
    id: Option<u32>,
    optional: bool,
}

struct Tokens<'a> {
    tokens: std::vec::IntoIter<&'a str>,
}

impl<'a> Tokens<'a> {
    fn lex(source: &'a str, count: &mut usize) -> Result<Self, &'static str> {
        let mut tokens = Vec::new();
        let mut remaining = source;
        while !remaining.is_empty() {
            let start = remaining.trim_start();
            if start.is_empty() {
                break;
            }
            if let Some(comment) = start.strip_prefix("//") {
                remaining = comment.split_once('\n').map_or("", |(_, rest)| rest);
            } else if let Some(comment) = start.strip_prefix("/*") {
                remaining = comment
                    .split_once("*/")
                    .map(|(_, rest)| rest)
                    .ok_or("ROS IDL 块注释未闭合")?;
            } else {
                let bytes = start.as_bytes();
                let width = match bytes[0] {
                    b'"' | b'\'' => quoted_width(bytes)?,
                    byte if byte.is_ascii_alphanumeric() || byte == b'_' => bytes
                        .iter()
                        .position(|b| !b.is_ascii_alphanumeric() && *b != b'_')
                        .unwrap_or(bytes.len()),
                    b':' if start.starts_with("::") => 2,
                    byte if byte.is_ascii_punctuation() => 1,
                    _ => return Err("ROS IDL 包含无效记号"),
                };
                *count += 1;
                if *count > MAX_TOKENS {
                    return Err("ROS IDL 超出语法预算");
                }
                tokens.push(&start[..width]);
                remaining = &start[width..];
            }
        }
        Ok(Self {
            tokens: tokens.into_iter(),
        })
    }

    fn peek(&self) -> Option<&'a str> {
        self.tokens.as_slice().first().copied()
    }

    fn next(&mut self) -> Result<&'a str, &'static str> {
        self.tokens.next().ok_or("ROS IDL 定义意外结束")
    }

    fn eat(&mut self, expected: &str) -> bool {
        if self.peek() == Some(expected) {
            self.tokens.next();
            true
        } else {
            false
        }
    }

    fn expect(&mut self, expected: &str) -> Result<(), &'static str> {
        self.eat(expected)
            .then_some(())
            .ok_or("ROS IDL 声明语法无效")
    }

    fn name(&mut self) -> Result<&'a str, &'static str> {
        self.next().and_then(|token| {
            identifier(token)
                .then_some(token)
                .ok_or("ROS IDL 标识符无效")
        })
    }

    fn number(&mut self) -> Result<u32, &'static str> {
        let token = self.next()?;
        let (digits, radix) = if let Some(hex) = token
            .strip_prefix("0x")
            .or_else(|| token.strip_prefix("0X"))
        {
            (hex, 16)
        } else if token.len() > 1 && token.starts_with('0') {
            (token, 8)
        } else {
            (token, 10)
        };
        u32::from_str_radix(digits, radix).map_err(|_| "ROS IDL 需要整数常量")
    }

    fn bound(&mut self) -> Result<usize, &'static str> {
        let size = self.number()?;
        if size == 0 {
            return Err("ROS IDL 数组、字符串和序列的上限必须为正数");
        }
        Ok(size as usize)
    }

    fn dimensions(&mut self, ty: Type) -> Result<Type, &'static str> {
        let mut dimensions = Vec::new();
        while self.eat("[") {
            if dimensions.len() == MAX_DEPTH {
                return Err("ROS IDL 数组维度过多");
            }
            dimensions.push(self.bound()?);
            self.expect("]")?;
        }
        if dimensions.is_empty() {
            Ok(ty)
        } else {
            Ok(Type::Array(Box::new(ty), dimensions))
        }
    }

    fn ty(&mut self, depth: usize) -> Result<Type, &'static str> {
        if depth >= MAX_DEPTH {
            return Err("ROS IDL 类型嵌套太深");
        }
        let absolute = self.eat("::");
        let first = self.name()?;
        if !absolute && first == "sequence" {
            self.expect("<")?;
            let item = Box::new(self.ty(depth + 1)?);
            let bound = self.eat(",").then(|| self.bound()).transpose()?;
            self.expect(">")?;
            return Ok(Type::Sequence(item, bound));
        }
        if !absolute && first == "string" {
            let bound = self.eat("<").then(|| self.bound()).transpose()?;
            if bound.is_some() {
                self.expect(">")?;
            }
            return Ok(Type::String(bound));
        }
        let primitive = match first {
            "boolean" => Some(Prim::Bool),
            "octet" | "char" | "uint8" => Some(Prim::Uint8),
            "int8" => Some(Prim::Int8),
            "short" | "int16" => Some(Prim::Int16),
            "uint16" => Some(Prim::Uint16),
            "long" if self.eat("long") => Some(Prim::Int64),
            "long" | "int32" => Some(Prim::Int32),
            "uint32" => Some(Prim::Uint32),
            "int64" => Some(Prim::Int64),
            "uint64" => Some(Prim::Uint64),
            "float" => Some(Prim::Float32),
            "double" => Some(Prim::Float64),
            "unsigned" if self.eat("short") => Some(Prim::Uint16),
            "unsigned" if self.eat("long") => Some(if self.eat("long") {
                Prim::Uint64
            } else {
                Prim::Uint32
            }),
            _ => None,
        };
        if let Some(primitive) = primitive {
            if absolute || self.peek() == Some("::") {
                return Err("ROS IDL 基本类型不能带作用域");
            }
            return Ok(Type::Scalar(primitive));
        }
        let mut path = if absolute {
            format!("::{first}")
        } else {
            first.to_owned()
        };
        while self.eat("::") {
            path.push_str("::");
            path.push_str(self.name()?);
        }
        Ok(Type::Structure(path))
    }

    fn annotations(&mut self) -> Result<Annotations, &'static str> {
        let mut result = Annotations::default();
        let mut seen = HashSet::new();
        while self.eat("@") {
            let annotation = self.name()?;
            if !seen.insert(annotation) && annotation != "verbatim" {
                return Err("ROS IDL 标注重复");
            }
            let layout = match annotation {
                "final" => Some(Extensibility::Final),
                "appendable" => Some(Extensibility::Appendable),
                "mutable" => Some(Extensibility::Mutable),
                "extensibility" => {
                    self.expect("(")?;
                    self.named_value();
                    let layout = match self.next()? {
                        "FINAL" => Extensibility::Final,
                        "APPENDABLE" => Extensibility::Appendable,
                        "MUTABLE" => Extensibility::Mutable,
                        _ => return Err("ROS IDL 可扩展性不受支持"),
                    };
                    self.expect(")")?;
                    Some(layout)
                }
                "autoid" => {
                    self.expect("(")?;
                    self.named_value();
                    self.expect("SEQUENTIAL")?;
                    self.expect(")")?;
                    None
                }
                "id" => {
                    self.expect("(")?;
                    self.named_value();
                    result.id = Some(self.number()?);
                    self.expect(")")?;
                    None
                }
                "optional" | "key" | "must_understand" => {
                    let value = if self.eat("(") {
                        self.named_value();
                        let value = match self.next()? {
                            "TRUE" => true,
                            "FALSE" => false,
                            _ => return Err("ROS IDL 布尔标注无效"),
                        };
                        self.expect(")")?;
                        value
                    } else {
                        true
                    };
                    if annotation == "optional" {
                        result.optional = value;
                    }
                    None
                }
                "default" | "unit" => {
                    self.expect("(")?;
                    let mut endings = vec![")"];
                    while let Some(&end) = endings.last() {
                        let token = self.next()?;
                        if token == end {
                            endings.pop();
                        } else {
                            match token {
                                "(" => endings.push(")"),
                                "[" => endings.push("]"),
                                "{" => endings.push("}"),
                                ")" | "]" | "}" | ";" => {
                                    return Err("ROS IDL 默认值或单位标注无效")
                                }
                                _ => {}
                            }
                            if endings.len() > MAX_DEPTH {
                                return Err("ROS IDL 默认值标注嵌套太深");
                            }
                        }
                    }
                    None
                }
                "nested" => None,
                "verbatim" => {
                    self.expect("(")?;
                    // This documentation-only annotation contains named string literals.
                    while !self.eat(")") {
                        let token = self.next()?;
                        if !identifier(token)
                            && !token.starts_with('"')
                            && !matches!(token, "=" | ",")
                        {
                            return Err("ROS IDL 文档标注无效");
                        }
                    }
                    None
                }
                _ => return Err("ROS IDL 标注可能影响线格式，无法安全投影"),
            };
            if let Some(layout) = layout {
                if result.layout.replace(layout).is_some() {
                    return Err("ROS IDL 可扩展性标注重复");
                }
            }
        }
        Ok(result)
    }

    fn named_value(&mut self) {
        if self.eat("value") {
            let _ = self.eat("=");
        }
    }
}
