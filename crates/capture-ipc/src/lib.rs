use capture_core::{
    protocol::{self, Request, MAX_FRAME},
    Error, Result, Store,
};
use serde_json::Value;
use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
#[cfg(windows)]
mod windows_security;
pub type SharedStore = Arc<Mutex<Store>>;
pub type OpenCallback = Arc<dyn Fn() + Send + Sync>;
pub fn data_dir() -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(std::env::var_os("LOCALAPPDATA").expect("LOCALAPPDATA is required"))
            .join("NobodyWorld")
            .join("Capture")
    }
    #[cfg(not(windows))]
    {
        let home = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                PathBuf::from(std::env::var_os("HOME").expect("HOME is required"))
                    .join(".local/share")
            });
        home.join("nobodyworld-capture")
    }
}
pub fn protect_directory(dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    if std::fs::symlink_metadata(dir)?.file_type().is_symlink() {
        return Err(Error::new(
            "PATH",
            "Profile directory must not be a symbolic link.",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    #[cfg(windows)]
    windows_security::protect_dir(dir)?;
    Ok(())
}
pub fn owner_token(dir: &Path, create: bool) -> Result<String> {
    let path = dir.join("owner.credential");
    if path.exists() {
        let data = std::fs::read(&path)?;
        #[cfg(windows)]
        let data = windows_security::protect(&data, false)?;
        return String::from_utf8(data)
            .map_err(|_| Error::new("CREDENTIAL", "Owner credential could not be read."));
    }
    if !create {
        return Err(Error::new(
            "CREDENTIAL",
            "Owner credential is missing. No replacement was generated.",
        ));
    }
    let token = protocol::secret();
    let data = token.as_bytes().to_vec();
    #[cfg(windows)]
    let data = windows_security::protect(&data, true)?;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(&data)?;
    file.sync_all()?;
    Ok(token)
}
pub fn profile_lock(dir: &Path) -> Result<File> {
    protect_directory(dir)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("broker.lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock)
        .map_err(|_| Error::new("ALREADY_RUNNING", "A companion already owns this profile."))?;
    Ok(lock)
}
pub fn endpoint(dir: &Path) -> String {
    #[cfg(windows)]
    {
        format!(
            r"\\.\pipe\nobodyworld-capture-{}",
            &protocol::hash(&dir.to_string_lossy().to_lowercase())[..24]
        )
    }
    #[cfg(not(windows))]
    {
        dir.join("broker.sock").to_string_lossy().into_owned()
    }
}
pub fn open_store(dir: &Path) -> Result<(File, SharedStore, String)> {
    let lock = profile_lock(dir)?;
    let db = dir.join("captures.db");
    let token = owner_token(dir, !db.exists())?;
    let store = Store::open(db)?;
    store.ensure_owner(&token)?;
    Ok((lock, Arc::new(Mutex::new(store)), token))
}
fn io_error() -> Error {
    Error::retry("UNAVAILABLE","Windows companion is not available. Start it from the Start menu; browser captures remain queued.")
}
pub async fn read_frame<S: AsyncRead + Unpin>(stream: &mut S) -> Result<Vec<u8>> {
    let mut header = [0u8; 4];
    stream.read_exact(&mut header).await?;
    let size = u32::from_le_bytes(header) as usize;
    if size == 0 || size > MAX_FRAME {
        return Err(Error::new(
            "FRAME_LIMIT",
            "Message exceeds the framing limit.",
        ));
    }
    let mut data = vec![0; size];
    stream.read_exact(&mut data).await?;
    Ok(data)
}
pub async fn write_frame<S: AsyncWrite + Unpin>(stream: &mut S, value: &Value) -> Result<()> {
    let data = serde_json::to_vec(value)?;
    if data.len() > MAX_FRAME {
        return Err(Error::new(
            "FRAME_LIMIT",
            "Reply exceeds the framing limit.",
        ));
    }
    stream.write_all(&(data.len() as u32).to_le_bytes()).await?;
    stream.write_all(&data).await?;
    stream.flush().await?;
    Ok(())
}
async fn connected<S: AsyncRead + AsyncWrite + Unpin>(
    mut stream: S,
    request: &Request,
) -> Result<Value> {
    write_frame(&mut stream, &serde_json::to_value(request)?).await?;
    let value = serde_json::from_slice(&read_frame(&mut stream).await?)?;
    Ok(value)
}
pub async fn request(dir: &Path, req: &Request) -> Result<Value> {
    let name = endpoint(dir);
    let operation = async {
        #[cfg(windows)]
        {
            let started = std::time::Instant::now();
            let stream = loop {
                match tokio::net::windows::named_pipe::ClientOptions::new().open(&name) {
                    Ok(s) => break s,
                    Err(e)
                        if e.raw_os_error() == Some(231)
                            && started.elapsed() < std::time::Duration::from_secs(2) =>
                    {
                        tokio::time::sleep(std::time::Duration::from_millis(30)).await
                    }
                    Err(_) => return Err(io_error()),
                }
            };
            connected(stream, req).await
        }
        #[cfg(not(windows))]
        {
            let stream = tokio::net::UnixStream::connect(&name)
                .await
                .map_err(|_| io_error())?;
            connected(stream, req).await
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(10), operation)
        .await
        .map_err(|_| {
            Error::retry(
                "TIMEOUT",
                "Companion acknowledgement timed out. Retry the same request ID.",
            )
        })?
}
async fn handle<S: AsyncRead + AsyncWrite + Unpin>(
    mut stream: S,
    store: SharedStore,
    on_open: Option<OpenCallback>,
) -> Result<()> {
    let body = tokio::time::timeout(std::time::Duration::from_secs(4), read_frame(&mut stream))
        .await
        .map_err(|_| Error::retry("TIMEOUT", "Incomplete message timed out."))??;
    let req: Request = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => {
            write_frame(
                &mut stream,
                &protocol::failure(
                    "invalid",
                    &Error::new("INVALID", "Malformed protocol request."),
                ),
            )
            .await?;
            return Ok(());
        }
    };
    let id = req.id.clone();
    let wants_open = req.op == "open_inbox";
    let response = tokio::task::spawn_blocking(move || match store.lock() {
        Ok(mut store) => store.dispatch(&req),
        Err(_) => protocol::failure(
            &req.id,
            &Error::new("STORAGE", "Companion storage lock is unavailable."),
        ),
    })
    .await
    .map_err(|_| Error::new("WORKER", "Companion task failed."))?;
    let response = if serde_json::to_vec(&response)?.len() > MAX_FRAME {
        protocol::failure(
            &id,
            &Error::new(
                "FRAME_LIMIT",
                "Result is too large for one response. Use a smaller query.",
            ),
        )
    } else {
        response
    };
    let response = if wants_open && response["ok"] == true {
        if let Some(callback) = on_open {
            callback();
            response
        } else {
            protocol::failure(&id,&Error::new("NO_UI","This headless companion cannot open a window. Start the desktop companion instead."))
        }
    } else {
        response
    };
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        write_frame(&mut stream, &response),
    )
    .await
    .map_err(|_| Error::retry("TIMEOUT", "Reply timed out."))??;
    Ok(())
}
pub async fn serve(dir: &Path, store: SharedStore, on_open: Option<OpenCallback>) -> Result<()> {
    let name = endpoint(dir);
    let permits = Arc::new(tokio::sync::Semaphore::new(24));
    #[cfg(windows)]
    {
        let mut listener = windows_security::pipe(&name, true)?;
        loop {
            listener.connect().await?;
            let next = windows_security::pipe(&name, false)?;
            let connected = std::mem::replace(&mut listener, next);
            let permit = permits
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| io_error())?;
            let store = store.clone();
            let cb = on_open.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let _ = handle(connected, store, cb).await;
            });
        }
    }
    #[cfg(not(windows))]
    {
        // Caller holds profile_lock; this is this profile's exact, application-owned socket.
        if Path::new(&name).exists() {
            std::fs::remove_file(&name)?;
        }
        let listener = tokio::net::UnixListener::bind(&name)?;
        loop {
            let (stream, _) = listener.accept().await?;
            let permit = permits
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| io_error())?;
            let store = store.clone();
            let cb = on_open.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let _ = handle(stream, store, cb).await;
            });
        }
    }
}
pub fn read_native<R: Read>(r: &mut R) -> Result<Value> {
    let mut header = [0u8; 4];
    r.read_exact(&mut header)?;
    let len = u32::from_le_bytes(header) as usize;
    if len == 0 || len > MAX_FRAME {
        return Err(Error::new("FRAME_LIMIT", "Native message exceeds limit."));
    }
    let mut body = vec![0; len];
    r.read_exact(&mut body)?;
    Ok(serde_json::from_slice(&body)?)
}
pub fn write_native<W: Write>(w: &mut W, value: &Value) -> Result<()> {
    let body = serde_json::to_vec(value)?;
    if body.len() > MAX_FRAME {
        return Err(Error::new("FRAME_LIMIT", "Native reply exceeds limit."));
    }
    w.write_all(&(body.len() as u32).to_le_bytes())?;
    w.write_all(&body)?;
    w.flush()?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_unicode_round_trip() {
        let v = serde_json::json!({"text":"αβ\n🪐"});
        let mut bytes = Vec::new();
        write_native(&mut bytes, &v).unwrap();
        assert_eq!(read_native(&mut &bytes[..]).unwrap(), v);
    }
    #[test]
    fn native_size_rejected_before_allocation() {
        assert_eq!(
            read_native(&mut &[0xff, 0xff, 0xff, 0xff][..])
                .unwrap_err()
                .code,
            "FRAME_LIMIT"
        );
    }
    #[test]
    fn native_truncated_rejected() {
        assert!(read_native(&mut &[12, 0, 0, 0, 123][..]).is_err());
    }
}
