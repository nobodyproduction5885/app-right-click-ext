use capture_core::Result;
#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("{}", error);
        std::process::exit(1);
    }
}
async fn run() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let dir = if args.get(1).map(String::as_str) == Some("--data-dir") {
        args.get(2)
            .map(std::path::PathBuf::from)
            .unwrap_or_else(capture_ipc::data_dir)
    } else {
        capture_ipc::data_dir()
    };
    let (_lock, store, _token) = capture_ipc::open_store(&dir)?;
    eprintln!("Capture service initialized. No management window is attached.");
    tokio::select! {result=capture_ipc::serve(&dir,store,None)=>result,_=tokio::signal::ctrl_c()=>Ok(())}
}
