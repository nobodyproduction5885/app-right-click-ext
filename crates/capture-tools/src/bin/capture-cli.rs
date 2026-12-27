use capture_core::{
    protocol::{new_id, Request},
    Error, Result,
};
use serde_json::{json, Value};
#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("{}", error);
        std::process::exit(1);
    }
}
async fn run() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || args[0] == "--help" {
        println!("capture-cli doctor | inspect [--request-id <id>] [--content <exact text>] [--data-dir <directory>] | request <operation> [--args <json-file>] [--credentials <json-file>] [--data-dir <directory>]\nWithout --credentials, owner authority is read from this profile's protected credential. Never give an agent this owner mode; use a scoped credential file.");
        return Ok(());
    }
    let flag = |key: &str| -> Option<&str> {
        args.iter()
            .position(|s| s == key)
            .and_then(|i| args.get(i + 1))
            .map(String::as_str)
    };
    let dir = flag("--data-dir")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(capture_ipc::data_dir);
    let token = if let Some(path) = flag("--credentials") {
        let config: Value = serde_json::from_slice(&std::fs::read(path)?)?;
        config["token"]
            .as_str()
            .ok_or_else(|| Error::new("CREDENTIAL", "Credential file needs a token."))?
            .to_string()
    } else {
        capture_ipc::owner_token(&dir, false)?
    };
    let (op, payload) = if args[0] == "doctor" {
        ("health", json!({}))
    } else if args[0] == "inspect" {
        let request_id = flag("--request-id").unwrap_or("");
        let content = flag("--content").unwrap_or("");
        if request_id.is_empty() && content.is_empty() {
            return Err(Error::new(
                "USAGE",
                "inspect requires --request-id and/or --content.",
            ));
        }
        (
            "acceptance.inspect",
            json!({"requestId":request_id,"content":content}),
        )
    } else if args[0] == "request" {
        let op = args
            .get(1)
            .map(String::as_str)
            .ok_or_else(|| Error::new("USAGE", "Specify an operation."))?;
        let payload = if let Some(path) = flag("--args") {
            serde_json::from_slice(&std::fs::read(path)?)?
        } else {
            json!({})
        };
        (op, payload)
    } else {
        return Err(Error::new("USAGE", "Unknown CLI command."));
    };
    let request = Request {
        v: 1,
        id: new_id(),
        op: op.into(),
        args: payload,
        token: Some(token),
        origin: None,
    };
    let response = capture_ipc::request(&dir, &request).await?;
    println!("{}", serde_json::to_string_pretty(&response)?);
    if response["ok"] != true {
        std::process::exit(2);
    }
    Ok(())
}
