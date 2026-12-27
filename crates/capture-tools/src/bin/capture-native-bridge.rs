#![cfg_attr(windows, windows_subsystem = "windows")]
use capture_core::{
    protocol::{self, Request},
    Error, Result,
};
use serde_json::Value;
fn main() {
    let result = run();
    if let Err(error) = result {
        let _ = capture_ipc::write_native(
            &mut std::io::stdout().lock(),
            &protocol::failure("bridge", &error),
        );
    }
}
fn run() -> Result<()> {
    let origin = std::env::args()
        .nth(1)
        .ok_or_else(|| Error::new("ORIGIN", "Native host requires a browser origin."))?;
    let root = std::env::current_exe()?
        .parent()
        .ok_or_else(|| Error::new("INSTALL", "Native host installation is invalid."))?
        .to_path_buf();
    let manifest: Value = serde_json::from_slice(&std::fs::read(root.join("native-host.json"))?)?;
    let allowed = manifest["allowed_origins"]
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v.as_str() == Some(&origin)));
    if !allowed {
        return Err(Error::new(
            "ORIGIN",
            "Extension is not in the installed native host allowlist.",
        ));
    }
    let value = capture_ipc::read_native(&mut std::io::stdin().lock())?;
    let mut req: Request = serde_json::from_value(value)?;
    if ![
        "hello",
        "pair",
        "catalog",
        "submit",
        "receipt",
        "open_inbox",
    ]
    .contains(&req.op.as_str())
    {
        return Err(Error::new(
            "FORBIDDEN",
            "Browser bridge does not expose this operation.",
        ));
    }
    req.origin = Some(origin);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let mut result = runtime.block_on(capture_ipc::request(&capture_ipc::data_dir(), &req));
    // Autostart is opt-in. Never fall back to a process still owned by Edge's job.
    if result
        .as_ref()
        .err()
        .is_some_and(|e| e.code == "UNAVAILABLE")
    {
        let config: Value = std::fs::read(root.join("bridge-config.json"))
            .ok()
            .and_then(|v| serde_json::from_slice(&v).ok())
            .unwrap_or(Value::Null);
        if config["autoStart"].as_bool() == Some(true) {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                use windows_sys::Win32::System::Threading::{
                    CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS,
                };
                let spawned = std::process::Command::new(root.join("nobodyworld-capture.exe"))
                    .arg("--background")
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .creation_flags(
                        CREATE_BREAKAWAY_FROM_JOB | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
                    )
                    .spawn();
                if spawned.is_ok() {
                    for _ in 0..20 {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                        result =
                            runtime.block_on(capture_ipc::request(&capture_ipc::data_dir(), &req));
                        if result.is_ok() {
                            break;
                        }
                    }
                }
            }
        }
    }
    let response = match result {
        Ok(v) => v,
        Err(e) => protocol::failure(&req.id, &e),
    };
    capture_ipc::write_native(&mut std::io::stdout().lock(), &response)?;
    Ok(())
}
