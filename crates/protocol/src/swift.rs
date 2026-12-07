//! Swift `Codable` types from the JSON schema of [`crate::schema`]. It covers only the shapes this contract
//! uses: objects, string enums, and `oneOf` unions tagged by a `const` property. An unknown tag or string
//! value decodes to `.unknown(String)`, so an older app keeps reading a newer server.

use serde_json::{Map, Value};
use std::fmt::Write;

/// The Swift source for every definition of `schema`.
pub fn swift(schema: &Value) -> String {
    let defs = schema["$defs"].as_object().expect("schema has $defs");
    let mut out = String::from(
        "// Generated from crates/protocol by `cargo run -p protocol --bin gen`. Do not edit.\n\nimport Foundation\n",
    );
    for (name, def) in defs {
        emit_def(&mut out, name, def);
    }
    out
}
fn emit_def(out: &mut String, name: &str, def: &Value) {
    if let Some(alts) = def["oneOf"].as_array() {
        if alts.iter().all(|a| a.get("const").is_some() || a.get("enum").is_some()) {
            // A string enum where some values carry their own docs.
            let values: Vec<Value> = alts
                .iter()
                .flat_map(|a| match a.get("const") {
                    Some(c) => vec![c.clone()],
                    None => a["enum"].as_array().unwrap().clone(),
                })
                .collect();
            emit_string_enum(out, name, def, &values);
        } else {
            emit_union(out, name, def, alts);
        }
    } else if let Some(values) = def["enum"].as_array() {
        emit_string_enum(out, name, def, values);
    } else if def["type"] == "object" {
        emit_struct(out, name, def, None);
    } else {
        panic!("swiftgen: unsupported definition {name}: {def}");
    }
}

fn doc(out: &mut String, indent: &str, def: &Value) {
    if let Some(d) = def["description"].as_str() {
        for line in d.lines() {
            writeln!(out, "{indent}/// {line}").unwrap();
        }
    }
}

/// The property every alternative pins with `const`.
fn tag_key(alts: &[Value]) -> String {
    let first = alts[0]["properties"].as_object().expect("union alternative must be an object");
    first
        .iter()
        .find(|(k, v)| v.get("const").is_some() && alts.iter().all(|a| a["properties"][k.as_str()].get("const").is_some()))
        .map(|(k, _)| k.clone())
        .expect("union without a common const tag")
}

fn emit_union(out: &mut String, name: &str, def: &Value, alts: &[Value]) {
    let tag = tag_key(alts);
    let cases: Vec<(String, String, String)> = alts
        .iter()
        .map(|a| {
            let wire = a["properties"][tag.as_str()]["const"].as_str().unwrap().to_owned();
            let case = camel(&wire, false);
            let payload = format!("{name}{}", camel(&wire, true));
            (wire, case, payload)
        })
        .collect();
    for (a, (_, _, payload)) in alts.iter().zip(&cases) {
        emit_struct(out, payload, a, Some(&tag));
    }
    out.push('\n');
    doc(out, "", def);
    writeln!(out, "public enum {name}: Codable, Sendable, Equatable {{").unwrap();
    for (a, (_, case, payload)) in alts.iter().zip(&cases) {
        doc(out, "    ", a);
        writeln!(out, "    case {}({payload})", ident(case)).unwrap();
    }
    writeln!(out, "    /// A `{tag}` this app does not know yet.").unwrap();
    writeln!(out, "    case unknown(String)\n").unwrap();
    writeln!(out, "    private enum TagKey: String, CodingKey {{ case tag = \"{tag}\" }}\n").unwrap();
    writeln!(out, "    public init(from decoder: any Decoder) throws {{").unwrap();
    writeln!(out, "        let tag = try decoder.container(keyedBy: TagKey.self).decode(String.self, forKey: .tag)").unwrap();
    writeln!(out, "        switch tag {{").unwrap();
    for (wire, case, payload) in &cases {
        writeln!(out, "        case \"{wire}\": self = .{}(try {payload}(from: decoder))", ident(case)).unwrap();
    }
    writeln!(out, "        default: self = .unknown(tag)\n        }}\n    }}\n").unwrap();
    writeln!(out, "    public func encode(to encoder: any Encoder) throws {{").unwrap();
    writeln!(out, "        var c = encoder.container(keyedBy: TagKey.self)").unwrap();
    writeln!(out, "        switch self {{").unwrap();
    for (wire, case, _) in &cases {
        writeln!(out, "        case .{}(let v): try c.encode(\"{wire}\", forKey: .tag); try v.encode(to: encoder)", ident(case)).unwrap();
    }
    writeln!(out, "        case .unknown(let t): try c.encode(t, forKey: .tag)\n        }}\n    }}\n}}").unwrap();
}

fn emit_string_enum(out: &mut String, name: &str, def: &Value, values: &[Value]) {
    out.push('\n');
    doc(out, "", def);
    writeln!(out, "public enum {name}: Codable, Sendable, Equatable {{").unwrap();
    let vals: Vec<&str> = values.iter().map(|v| v.as_str().unwrap()).collect();
    for v in &vals {
        writeln!(out, "    case {}", ident(&camel(v, false))).unwrap();
    }
    writeln!(out, "    /// A value this app does not know yet.\n    case unknown(String)\n").unwrap();
    writeln!(out, "    public init(from decoder: any Decoder) throws {{").unwrap();
    writeln!(out, "        let s = try decoder.singleValueContainer().decode(String.self)").unwrap();
    writeln!(out, "        switch s {{").unwrap();
    for v in &vals {
        writeln!(out, "        case \"{v}\": self = .{}", ident(&camel(v, false))).unwrap();
    }
    writeln!(out, "        default: self = .unknown(s)\n        }}\n    }}\n").unwrap();
    writeln!(out, "    public func encode(to encoder: any Encoder) throws {{\n        var c = encoder.singleValueContainer()").unwrap();
    writeln!(out, "        switch self {{").unwrap();
    for v in &vals {
        writeln!(out, "        case .{}: try c.encode(\"{v}\")", ident(&camel(v, false))).unwrap();
    }
    writeln!(out, "        case .unknown(let s): try c.encode(s)\n        }}\n    }}\n}}").unwrap();
}

/// A struct of the object's properties; `skip` is the union tag, which the enum reads and writes.
fn emit_struct(out: &mut String, name: &str, def: &Value, skip: Option<&str>) {
    let empty = Map::new();
    let props = def["properties"].as_object().unwrap_or(&empty);
    let required: Vec<&str> = def["required"].as_array().map(|r| r.iter().filter_map(|v| v.as_str()).collect()).unwrap_or_default();
    out.push('\n');
    if skip.is_none() {
        doc(out, "", def);
    }
    writeln!(out, "public struct {name}: Codable, Sendable, Equatable {{").unwrap();
    let mut fields = Vec::new();
    for (key, schema) in props {
        if Some(key.as_str()) == skip {
            continue;
        }
        let (ty, nullable) = swift_type(schema);
        let optional = nullable || !required.contains(&key.as_str());
        let ty = if optional { format!("{ty}?") } else { ty };
        doc(out, "    ", schema);
        writeln!(out, "    public var {}: {ty}", ident(key)).unwrap();
        fields.push((key.clone(), ty));
    }
    let params: Vec<String> = fields.iter().map(|(k, t)| format!("{}: {t}{}", ident(k), if t.ends_with('?') { " = nil" } else { "" })).collect();
    writeln!(out, "\n    public init({}) {{", params.join(", ")).unwrap();
    for (k, _) in &fields {
        writeln!(out, "        self.{} = {}", ident(k), ident(k)).unwrap();
    }
    writeln!(out, "    }}\n}}").unwrap();
}

/// The Swift type of a property schema, and whether it admits `null`.
fn swift_type(s: &Value) -> (String, bool) {
    if let Some(r) = s["$ref"].as_str() {
        return (r.rsplit('/').next().unwrap().to_owned(), false);
    }
    if let Some(any) = s["anyOf"].as_array() {
        let non_null: Vec<&Value> = any.iter().filter(|v| v["type"] != "null").collect();
        assert_eq!(non_null.len(), 1, "swiftgen: unsupported anyOf {s}");
        return (swift_type(non_null[0]).0, non_null.len() < any.len());
    }
    let (ty, nullable) = match &s["type"] {
        Value::String(t) => (t.as_str(), false),
        Value::Array(ts) => {
            let non_null: Vec<&str> = ts.iter().filter_map(|t| t.as_str()).filter(|t| *t != "null").collect();
            assert_eq!(non_null.len(), 1, "swiftgen: unsupported type list {s}");
            (non_null[0], non_null.len() < ts.len())
        }
        _ => panic!("swiftgen: property without a type {s}"),
    };
    let t = match ty {
        "string" => "String".to_owned(),
        "boolean" => "Bool".to_owned(),
        "number" => "Double".to_owned(),
        "integer" => match s["format"].as_str() {
            Some("uint64") => "UInt64",
            Some("uint32") => "UInt32",
            Some("int32") => "Int32",
            _ => "Int64",
        }
        .to_owned(),
        // An item that may be null stays optional inside the array, such as a gap in a chart's series.
        "array" => match swift_type(&s["items"]) {
            (item, true) => format!("[{item}?]"),
            (item, false) => format!("[{item}]"),
        },
        // A map keyed by strings, such as where each box of a routine's flow sits.
        "object" if s["additionalProperties"].is_object() => format!("[String: {}]", swift_type(&s["additionalProperties"]).0),
        other => panic!("swiftgen: unsupported type {other}"),
    };
    (t, nullable)
}

/// `turn.snapshot` → `turnSnapshot` (or `TurnSnapshot` with `upper`).
fn camel(wire: &str, upper: bool) -> String {
    let mut out = String::new();
    let mut up = upper;
    for ch in wire.chars() {
        if ch == '.' || ch == '_' || ch == '-' {
            up = true;
        } else if up {
            out.extend(ch.to_uppercase());
            up = false;
        } else {
            out.push(ch);
        }
    }
    out
}

fn ident(name: &str) -> String {
    const KEYWORDS: &[&str] = &["default", "case", "protocol", "class", "struct", "enum", "func", "var", "let", "in", "is", "as", "self", "Type", "where", "import", "return", "extension", "operator", "init", "deinit", "subscript", "repeat", "switch", "throw", "try", "true", "false", "nil", "static", "public", "private", "internal"];
    if KEYWORDS.contains(&name) { format!("`{name}`") } else { name.to_owned() }
}
