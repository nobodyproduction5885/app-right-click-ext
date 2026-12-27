fn main() {
    tauri_build::build();
    // Keep Tauri's generated JSON compatible with the unchanged source-hygiene gate.
    let schemas = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap())
        .join("gen/schemas");
    for entry in std::fs::read_dir(schemas).expect("read generated Tauri schemas") {
        let path = entry.expect("read schema entry").path();
        if path
            .extension()
            .is_some_and(|extension| extension == "json")
        {
            let mut bytes = std::fs::read(&path).expect("read generated schema");
            if !bytes.ends_with(b"\n") {
                bytes.push(b'\n');
                std::fs::write(&path, bytes).expect("finish generated schema with newline");
            }
        }
    }
}
