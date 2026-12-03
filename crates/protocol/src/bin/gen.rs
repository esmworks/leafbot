//! Writes the JSON schema and the generated Swift types into the repository. With `--check` it writes
//! nothing and fails when either file is out of date.

use std::path::{Path, PathBuf};

fn main() {
    let check = std::env::args().any(|a| a == "--check");
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let schema = protocol::schema();
    let mut stale = false;
    let mut put = |path: PathBuf, text: String| {
        if std::fs::read_to_string(&path).unwrap_or_default() == text {
            return;
        }
        if check {
            eprintln!("out of date: {}", path.display());
            stale = true;
        } else {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, text).unwrap();
            println!("wrote {}", path.display());
        }
    };
    put(root.join("crates/protocol/schema.json"), serde_json::to_string_pretty(&schema).unwrap() + "\n");
    put(root.join("apps/ios/OrbKit/Sources/OrbKit/Protocol.swift"), protocol::swift::swift(&schema));
    if stale {
        std::process::exit(1);
    }
}
